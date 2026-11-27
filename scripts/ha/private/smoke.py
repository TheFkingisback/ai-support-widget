"""Exercise private HTTPS, SDK integrity, session isolation and retries. Run on the rehearsal data host."""
import concurrent.futures
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import sys
import time
import uuid

HOST = "support-ai.pontes.uk"
ROOT = Path(__file__).resolve().parent
PORTS = [int(v) for v in os.getenv("ORIGIN_PORTS","22443").split(",")]
TLS = ssl.create_default_context(cafile=str(ROOT/"private/public-ca.crt"))


def request(port, path, credential=None, payload=None, expected=200, binary=False):
    conn = http.client.HTTPSConnection(HOST, timeout=100, context=TLS)
    headers = {"Host": HOST}
    if credential:
        headers["Authorization"] = "Bearer " + credential
    if payload is not None:
        headers["Content-Type"] = "application/json"
    try:
        conn.sock = TLS.wrap_socket(socket.create_connection(("127.0.0.1",port),timeout=100),server_hostname=HOST)
        conn.request("GET" if payload is None else "POST", path, headers=headers,
                     body=None if payload is None else json.dumps(payload).encode())
        response = conn.getresponse()
        body = response.read()
        if response.status != expected:
            try: code = json.loads(body).get("error","")
            except ValueError: code = ""
            raise RuntimeError(f"{path.split('/')[1]} returned {response.status} {code}, expected {expected}")
        return body if binary else json.loads(body)
    finally:
        conn.close()


def main():
    if not (ROOT / "private/support-rehearsal-v1").is_file():
        raise SystemExit("Private rehearsal marker required")
    release = Path(sys.argv[1]).resolve()
    source = json.loads((release/"integration/v4/context.example.json").read_text())
    artifact = json.loads((release/"integration/v4/widget.manifest.json").read_text())
    for port in PORTS:
        assert request(port,"/api/ready")["ok"]
        assert request(port,"/api/health")["db"] == "ok"
        assert b"<html" in request(port,"/",binary=True).lower()
        assert hashlib.sha256(request(port,"/"+artifact["file"],binary=True)).hexdigest() == artifact["sha256"]
    tenant = "private_qa_"+uuid.uuid4().hex
    ident = "sik_"+uuid.uuid4().hex
    cred = ident+"."+secrets.token_urlsafe(32)
    hashed = hashlib.sha256(cred.encode()).hexdigest()
    sql = f"""insert into tenants(id,name,api_base_url,service_token,config)
        values('{tenant}','Private QA','','','{{"maxContextBytes":1000000,"maxEventWindowHours":24,"maxLogLines":100,"maxDocs":5,"modelPolicy":"fast"}}');
        insert into integration_credentials(tenant_id,id,token_hash) values('{tenant}','{ident}','{hashed}');"""
    def db(sql):
        return subprocess.run(["docker","compose","--env-file","data.env","-f","data.yml","exec","-T","-u","postgres","db",
            "psql","-AtXq","-v","ON_ERROR_STOP=1","-d","support"],input=sql,text=True,capture_output=True,check=True,cwd=ROOT).stdout.strip()
    db("begin;"+sql+"commit;")
    last = PORTS[-1]
    try:
        def turn(index):
            start = time.perf_counter()
            first, second = PORTS[index % len(PORTS)], PORTS[(index+1) % len(PORTS)]
            user = "qa-"+str(index)
            token = request(first,"/api/widget/sessions",cred,{"userId":user})["jwt"]
            context = {**source,"userState":{**source["userState"],"userId":user,"tenantId":tenant}}
            key = str(uuid.uuid4())
            body = {"message":"Teste de continuidade do suporte.","clientTurnId":key,"context":context}
            case = request(second,"/api/cases",token,body)
            assert case["aiMessage"]["content"]
            path = "/api/cases/"+case["case"]["id"]
            assert request(first,"/api/cases",token,body)["aiMessage"]["id"] == case["aiMessage"]["id"]
            request(second,"/api/cases",token,{**body,"message":"Outro pedido."},409)
            request(first,"/api/turns/"+key+"/resume-creation",token,{})
            history = request(first,path,token)
            assert sum(m["id"]==case["aiMessage"]["id"] for m in history["messages"]) == 1
            return round((time.perf_counter()-start)*1000),path
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(turn,range(4)))
        stranger = request(last,"/api/widget/sessions",cred,{"userId":"other"})["jwt"]
        request(PORTS[0],results[0][1],stranger,expected=404)
        elapsed = sorted(ms for ms,_ in results)
        print(json.dumps({"origins":len(PORTS),"parallel_authenticated_flows":len(results),
                          "flow_ms":elapsed,"sdk_sha256":artifact["sha256"],"cross_user_http":404,
                          "idempotency_conflict_http":409,"consistent_histories":len(results)}))
    finally:
        db(f"delete from integration_credentials where tenant_id='{tenant}'")

if __name__=="__main__":
    main()
