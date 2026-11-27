FROM quay.io/coreos/etcd:v3.5.24@sha256:a193bdd3c1d1d11de961b6600231b2b3b4c4e092848dbb7d4c0e03b709ac7594 AS etcd
FROM pgvector/pgvector:pg16@sha256:7d400e340efb42f4d8c9c12c6427adb253f726881a9985d2a471bf0eed824dff
COPY --from=etcd /usr/local/bin/etcd /usr/local/bin/etcd
RUN apt-get update && apt-get install -y --no-install-recommends patroni haproxy \
    && rm -rf /var/lib/apt/lists/*
