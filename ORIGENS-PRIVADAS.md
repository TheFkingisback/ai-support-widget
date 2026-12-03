# Operação do Support-AI na FKB1 e na FKB2

## Recuperação do chat em 27/11/2026

As duas APIs passaram a gravar no PostgreSQL o trabalho aceito e o resultado cifrado dos novos turnos identificados. A migração `012-durable-turns.sql` chegou à réplica síncrona. Os workers recuperam do banco as entradas desaparecidas da fila Redis. As sessões novas também têm uma cópia cifrada no banco com a mesma expiração. O SDK 0.3.2 consulta o resultado de um envio interrompido com o mesmo identificador. Os integradores que hospedam uma cópia do SDK podem atualizar o arquivo pelos downloads versionados.

O domínio público respondeu a uma conversa de verificação após a atualização. A consulta pelas duas origens encontrou a mesma mensagem uma vez. O reenvio devolveu a resposta original e outra identidade recebeu 404 ao consultar a conversa.

Na atualização final, 71 das 73 sondagens públicas de `/api/ready` retornaram 200 e duas retornaram 503. Os logs mostraram sondagens que atingiram o limite de 3,5 segundos. Após a atualização, as 35 sondagens consecutivas retornaram 200. A consulta do recibo do turno pelo domínio e pelas duas origens devolveu a mesma mensagem apenas para a identidade autorizada. A Cloudflare marcou as duas FKBs saudáveis e a Edu permaneceu fora do balanceador.

As duas FKBs produziram cópias cifradas em `20261127T162659Z`. A restauração isolada de cada cópia verificou o PostgreSQL, o Redis, as chaves da aplicação, a migração 012 e as duas tabelas novas.

No ensaio isolado com três membros, a API real, o SDK 0.3.2 e um modelo sintético, cada rodada enviou uma mensagem em uma conversa aberta e abriu duas conversas simultâneas. Após interromper os serviços de cada membro, os três envios terminaram pelo SDK. Cada histórico continha uma única mensagem de cada lado. As APIs sobreviventes registraram zero reinicializações automáticas. O roteamento do domínio foi simulado. Os tempos incluem a detecção, a retomada e o processamento do modelo de teste.

| Membro interrompido | Dados disponíveis para nova escrita | Três respostas entregues ao SDK |
| --- | ---: | ---: |
| Primeiro membro com API | 8,0 s | 85,6 s |
| Segundo membro com API | 7,2 s | 88,5 s |
| Terceiro membro, dedicado aos dados | 25,3 s | 26,5 s |

O PostgreSQL comercial e o Redis comercial continuam com o primário na FKB1 e a réplica na FKB2. O cluster com eleição automática precisa de um terceiro host permanente fora da Edu. O material para o cluster e o ensaio de perda de membro estão em [scripts/ha/cluster](scripts/ha/cluster/README.md).

As duas FKBs já têm os arquivos de preparação em `/opt/support-ai-live/ha-candidate/5767b147e37feb02`. O arquivo `ha-image.env` em cada uma aponta para a imagem de PostgreSQL com Patroni, etcd e HAProxy de digest `sha256:8d428ff111278205e6917f8851c5c6c86f1c2e9d671185e0d1022c362e0a3041`, conferida nas duas máquinas. Esses arquivos ficam reservados para a migração futura.

## Produção em 27/11/2026 após a retirada da Edu

O PostgreSQL gravável e o Redis primário estão na FKB1. A FKB2 recebe WAL por replicação síncrona e mantém uma réplica Redis. As APIs comerciais da FKB1 e da FKB2 rodam as mesmas imagens e compartilham esse estado. Os antigos escritores da Edu estão parados com reinicialização automática desabilitada. As duas FKBs continuam operando com seus enlaces à antiga fonte desligados.

O balanceador de `support-ai.pontes.uk` está ativo desde 27/11/2026 às 15h23 UTC. **Desde as 15h31 UTC, somente FKB1 e FKB2 recebem tráfego público**, pelos respectivos túneis da Cloudflare. A seleção é aleatória, com pesos iguais e sem afinidade de sessão. A FKB1 é o fallback. O monitor verifica `/api/ready` por HTTPS na região ENAM. O pool do Support-AI na Edu está desabilitado e desvinculado do balanceador.

O registro DNS subjacente é um CNAME com proxy apontando para o túnel da FKB1. Se o balanceador for desabilitado, o domínio continuará apontando para uma FKB. O worker embutido na API da Edu foi drenado e o processo encerrou com código 0 e reinicialização automática desabilitada.

Após a retirada do pool, 54 requisições públicas retornaram 200. Os registros mostraram 24 na FKB1, 30 na FKB2 e zero na Edu. Com o worker da Edu parado, uma conversa pelo domínio recebeu resposta do modelo, apresentou o mesmo histórico nas duas FKBs e devolveu a mesma mensagem ao repetir o envio.

Para conferir cada origem ativa, execute `bash /opt/support-ai-live/verify-host.sh after` na FKB1 e na FKB2. Os serviços comerciais usam o projeto Compose `support-live-app` em `/opt/support-ai-live/app`. O SDK na retirada da Edu era o 0.3.1. A retirada se aplica ao Support-AI. Nesta conferência, `chronosfy.com` e `pixlojista.com.br` ainda tinham registros A de origem apontando para a Edu.

### Verificações durante a transição

Em produção, uma sessão emitida na FKB1 abriu uma conversa pelo domínio público, recebeu uma resposta do modelo e recuperou a mesma mensagem nas três origens. A repetição na FKB2 devolveu o mesmo resultado, a mudança do conteúdo com o mesmo identificador recebeu 409 e outro usuário recebeu 404. As 30 sondagens públicas de saúde durante a virada retornaram 200. A maior espera foi de 43,12 segundos. As duas FKBs restauraram suas primeiras cópias horárias posteriores à promoção.

Após a ativação, os identificadores de uma rodada de 18 requisições públicas apareceram, cada um uma única vez, nos registros das três origens. Todas retornaram 200. Uma conversa de teste pelo domínio balanceado recebeu resposta do modelo, manteve o histórico nas três máquinas e devolveu a mesma mensagem quando o envio foi repetido.

## Histórico da preparação para a retirada da Edu

Em 27/11/2026, o domínio público `support-ai.pontes.uk` continuava na Edu. O destino do serviço é FKB1 como primário de PostgreSQL e Redis, FKB2 como réplica e as duas FKBs servindo o mesmo site, SDK e API. Durante a transição a Edu também pode servir a aplicação apontando para a FKB1. O retorno à Edu descrito no relatório original deixa de existir quando ela sai do pool.

| Componente | Instalação verificada |
| --- | --- |
| Dados comerciais | As duas FKBs receberam réplicas físicas do PostgreSQL e do Redis da Edu. O transporte entre máquinas usa SSH com chaves distintas, verificação da chave do servidor e encaminhamentos restritos a portas de loopback. Banco e fila ficam em rede Docker privada. |
| Aplicação comercial | Imagens verificadas pelos digests nas três máquinas. O projeto `support-live-app` usa `/opt/support-ai-live/app`. O site respondeu 200 nas três. A API e o worker estão preparados para o mesmo escritor `support-writer`; ficam parados enquanto esse destino está somente para leitura. Os contêineres públicos antigos continuam atendendo na Edu. |
| Backups | O backup original `20261127T144210Z` foi restaurado separadamente nas duas FKBs. Cada FKB também produz seu próprio backup horário, cifrado para as duas chaves públicas, e mantém sete dias de cópias. As primeiras cópias horárias passaram por restauração do PostgreSQL e verificação do arquivo Redis e das chaves da aplicação. Os dumps de PostgreSQL e Redis são capturados separadamente. |
| Ensaio | Quatro conversas autenticadas alternaram entre as três origens. Outras quatro alternaram apenas entre as FKBs. O Chromium abriu o widget 0.3.1 na FKB2 com uma sessão emitida na FKB1 e recuperou o histórico após recarregar a página. Em uma base e fila descartáveis nos três hosts, a parada dos escritores da Edu, promoção da FKB1, replicação para a FKB2 e reinício dessa réplica levaram 42,9 segundos. Os dados anteriores e posteriores chegaram ao destino e a repetição preservou um único recibo. |
| Cloudflare | Há um túnel independente por máquina e um monitor HTTPS de `/api/ready` com o hostname comercial. A FKB1 também tem um ingresso HTTPS próprio, verificado com o certificado de origem. A configuração da conta tem um pool desabilitado para a FKB1. O cadastro de Edu e FKB2 foi recusado pela cota de origens. O DNS público continua apontando para a Edu. |

### Virada dos dados antes de distribuir tráfego

1. Execute `bash /opt/support-ai-live/verify-host.sh before` nas três máquinas. Confira os backups horários, o último restore, os dois fluxos de WAL e as duas réplicas Redis. A revisão candidata já adotou o histórico de migrações de produção e aplicou a migração 011.
2. Na janela acordada, drene a API antiga e o worker. Confira os trabalhos ativos, em espera, priorizados e agendados da fila `support-ai-turns-v1` e as propostas `executing` ou `unknown`. Preserve os trabalhos pendentes. Uma ação de resultado incerto exige consulta ao receptor antes de repetição. Pare a API antiga com encerramento gracioso e confirme a saída do processo.
3. Com os escritores drenados, registre o identificador e a posição de WAL do primário e o identificador e o offset do Redis. Aguarde os dois destinos alcançarem essas posições na mesma linhagem. Desabilite a reinicialização automática e pare os contêineres comerciais antigos de API, PostgreSQL e Redis. Verifique o isolamento na própria Edu antes de promover. Mantenha os volumes para recuperação.
4. Promova o PostgreSQL da FKB1 com `pg_promote` e o Redis com `REPLICAOF NO ONE`. Persista a mudança do Redis com `CONFIG REWRITE`. Na FKB2, altere `primary_conninfo` para `host=support-fkb1 port=5432 user=support_geo_rep application_name=support_fkb2 passfile=/run/support/pgpass sslmode=disable` e recarregue o PostgreSQL. O enlace remoto usa o túnel SSH com chave fixada. Reaponte o Redis para `support-fkb1 6379` e persista a configuração. Confirme a nova linha do tempo e a fila. Na FKB1, configure `synchronous_standby_names='FIRST 1 (support_fkb2)'`, recarregue e confirme `sync_state='sync'`. Remova a dependência dos túneis `support-source-link` nas duas FKBs.
5. Em cada diretório `/opt/support-ai-live/app`, execute `docker compose -p support-live-app --env-file release.env -f docker-compose.origin.yml -f live.yml up -d --no-deps --force-recreate --pull never server`. Confira `verify-host.sh after` nas três máquinas. Na Edu, confirme que o vhost ativo corresponde a `nginx-before.conf`. O candidato validado `nginx-fkb-data.conf` direciona a entrada comercial existente à nova aplicação local. Teste a configuração antes do reload e valide uma conversa autenticada pelo domínio. A partir da primeira escrita na FKB1, qualquer reversão da aplicação precisa usar o banco e a fila promovidos.

### Ativação posterior e liberação física

A configuração de operação `support-ai-balancing-disabled.template.json` em `PontesOps/ha` contém as fases de três e de duas origens e o registro de contingência que substituirá o A da Edu. Complete a cota e os pools específicos do Support-AI. O arquivo preparado `/opt/support-ai-live/app/allow-cloudflare.sh` na FKB1 libera somente as faixas IPv4 da Cloudflare para a porta 443 daquele endereço. Reconfira as faixas antes de aplicá-lo. O ingresso da FKB2 usa o túnel. Faça estas verificações ainda com o balanceamento desligado.

Depois do aceite, habilite o balanceamento **somente** para `support-ai.pontes.uk`, com as três origens. Valide site, SDK, sessão, escrita, histórico e fila ao alternar entre elas. Para a retirada, drene as conexões da Edu, retire-a dos pools, confira o fallback e substitua o A subjacente que ainda aponta para ela. Valide novamente com apenas as FKBs e com os enlaces à Edu parados. Confira também os domínios das integrações antes de liberar a máquina inteira. Em 27/11/2026, `trackshare.pontes.uk`, `chronosfy.com` e `pixlojista.com.br` ainda tinham registros de origem na Edu.

## Histórico da bancada

Os comandos abaixo preparam o Support-AI em rede privada. Use credenciais, banco, filas e conectores sintéticos durante a homologação. A entrada pública dos oito produtos continua na Edu até o aceite global.

## Publicação

1. No checkout da revisão de release, defina `DOMAIN` com o hostname comercial e `REGISTRY_PREFIX` com o repositório privado das imagens. Execute `bash scripts/build-origin-images.sh`. Guarde os dois valores de `SERVER_IMAGE` e `WEB_IMAGE` que o comando imprimir, incluindo os digests. Guarde também o par anterior para reversão.
2. Configure em cada origem um arquivo privado apontado por `SERVER_ENV_FILE`. Use os nomes de ambiente do servidor no Compose de produção. Configure `DATABASE_URL` para o primário PostgreSQL e `REDIS_URL` para o primário Redis, ambos por endpoints estáveis, autenticados e cifrados, com validação de certificado. Use o mesmo conjunto de chaves da aplicação nas duas instâncias do mesmo ambiente. O worker está embutido em cada API. O Compose das origens só publica portas em loopback.
3. Disponibilize a extensão pgvector nos servidores PostgreSQL e habilite `vector` no banco do suporte. A partir da rede privada, aplique o schema com a imagem de servidor escolhida e uma credencial de migração. Passe a conexão em um arquivo protegido contendo `DATABASE_URL`.

   ```sh
   docker run --rm --env-file "$MIGRATION_ENV_FILE" "$SERVER_IMAGE" node ops/migrate.mjs
   ```

   Para adotar um banco anterior ao controle de versões, restaure primeiro o backup em um banco separado e confira a revisão que executou os SQLs. Para a instalação verificada em `be3d77a93732`, acrescente `--baseline-be3d77a93732` na primeira execução. O comando confere os hashes conhecidos e marcadores do schema antes de cadastrar o histórico. Bancos novos executam os SQLs. Uma transação e uma trava do PostgreSQL protegem o conjunto inteiro.
4. Com as variáveis exportadas, execute `bash scripts/activate-origin.sh` em cada FKB. Pelo túnel com o host e o certificado corretos, confira a página, os bytes do SDK e `/api/ready`. A rota de prontidão grava no PostgreSQL e aguarda um job sintético na fila do chat. Um resultado positivo fica em cache por 30 segundos (`READY_CACHE_SECONDS`, de 1 a 60) e uma falha, por um segundo. A sonda não chama o modelo.
5. Para reverter a aplicação, retire a origem do tráfego, drene o worker e execute o mesmo comando com os dois digests anteriores compatíveis com o schema. As configurações do proxy que atendem a API devem desabilitar a repetição automática de POST após perda da resposta. Integrações REST devem guardar um UUID por intenção e reutilizá-lo nas tentativas.

O Compose também ativa `REQUIRE_TURN_ID=1`. Clientes REST podem enviar o UUID no campo `clientTurnId` ou no cabeçalho `Idempotency-Key`. A criação de conversa e o envio de mensagem sem identificador recebem HTTP 428 antes de criar o caso ou executar o turno. Habilite a mesma política na Edu quando todos os clientes estiverem compatíveis.

## Perda de uma origem de dados

A autoridade de promoção precisa isolar o primário antigo antes de permitir escrita no novo primário. O Compose das origens ativa `REQUIRE_SYNC_STANDBY=1`. A sonda de prontidão e a reserva que precede uma escrita MCP exigem `synchronous_commit=on` ou `remote_apply` e uma lista de réplicas síncronas configurada. O commit aguarda a réplica. Promova apenas uma réplica comprovadamente atualizada. Se a rede impedir essa comprovação, suspenda as confirmações. Antes de reabrir escritas com a mesma garantia, disponha novamente de uma réplica síncrona. A reversão do tráfego para a Edu requer que ela aponte para o mesmo estado promovido.

Redis deve usar persistência, `noeviction` e um único primário. Após promoção, confira a fila e as sessões. A API usa o PostgreSQL para identificar turnos já aceitos. Um JWT novo que exigia ferramentas passa a pedir renovação se o vínculo do Redis desaparecer. A renovação pode exigir nova apresentação de uma proposta ainda pendente. Uma ação em execução ou incerta requer consulta ao receptor.

## Consulta ao recibo Pix

Para uma proposta confirmada do conector `pixlojista`, execute o comando abaixo em uma máquina de operação. Defina `DATABASE_URL` para o banco do suporte, `PIX_SUPPORT_TENANT` para o tenant Pix e `PIX_RECEIPTS_DATABASE_URL` para uma conexão **somente leitura** no banco Pix. Essa credencial precisa de leitura das colunas consultadas em `integration_operations`, `integration_grants` e `support_identities`. Mantenha-a fora dos servidores web.

```sh
node server/ops/reconcile-pix.mjs "$ACTION_ID"
```

O comando cruza o ID da ação, a operação e a identidade da pessoa e da loja com o recibo do portal. Um único recibo HTTP 2xx permite salvar o resultado do despacho, uma mensagem no histórico e um registro de auditoria na mesma transação. Um 202 continua indicando que o Pix aceitou a solicitação. Com recibo ausente, ambíguo ou pendente, a saída é 2 e a ação permanece bloqueada para nova execução.

Para automatizar, coloque essas três variáveis no arquivo privado indicado por `PIX_RECEIPTS_ENV_FILE` e exporte `COMPOSE_PROFILES=pix-receipts` antes da ativação. O processo consulta as pendências a cada 30 segundos. Para ações ainda marcadas em execução, ele aguarda 90 segundos antes da consulta. O modo `--pending` executa uma varredura avulsa. Quando encontra o recibo, uma repetição do turno original passa a receber a mesma mensagem registrada no histórico.

## Ensaio local reproduzível

Com Node 24, dependências do workspace e Docker local, execute os comandos abaixo. O ensaio cria uma rede e contêineres descartáveis. As duas APIs executam o servidor compilado em processos independentes. O modelo e o receptor MCP são sintéticos.

```sh
npm run build --workspace @ai-support/server
node scripts/ha/verify.mjs
```

O ensaio usa uma réplica PostgreSQL síncrona, espera a réplica Redis alcançar o primário e só promove depois de parar os escritores antigos. A máquina única de laboratório, o retorno coordenado dos oito produtos à Edu e a operação na rede real das FKBs têm condições de falha diferentes.

Para reproduzir a perda de resposta no navegador, defina `CHROMIUM_BIN` com o caminho do Chromium Headless Shell e execute `node scripts/ha/verify-browser.mjs`. Ele abre o SDK empacotado em um perfil temporário, interrompe a resposta HTTP após o registro da conversa e recarrega a página.

## Bancada privada instalada

Em 27/11/2026, a FKB1 recebeu a aplicação do commit `ad5679a8304b`. O diretório da bancada é `/opt/support-ai-private`. O registro de imagens usa a porta local 22540. O HTTPS de homologação usa a porta local 22443 e o nome `support-ai.pontes.uk`. A CA de homologação fica em `private/public-ca.crt`. Os serviços de dados têm TLS e credenciais próprias. O modelo da bancada devolve uma resposta sintética quando recebe a chave reservada para esse ensaio. O transporte HTTPS dos conectores MCP continua usando a validação da aplicação.

Para reproduzir a bancada em um host Linux com Docker Compose, copie `scripts/ha/private/` e `docker-compose.origin.yml` para esse diretório privado. Disponibilize as imagens já verificadas com os nomes locais `support-private/server:<revisão>` e `support-private/web:<revisão>`. O instalador cadastra os digests no registro local, inicializa um banco de homologação vazio, aplica as migrações e verifica a gravação síncrona e a réplica Redis. Guarde o código usado para gerar as imagens em `src-<revisão>`. Execute os comandos como operador no host da bancada.

```sh
cd /opt/support-ai-private
bash install.sh ad5679a8304b
python3 smoke.py src-ad5679a8304b
bash check-standby.sh
```

As duas réplicas dessa configuração de bancada ficam no mesmo host dos seus primários. Ela permite testar perda de processo, integridade, isolamento e recuperação do cliente. Uma distribuição entre domínios de falha exige provisionar os endpoints privados compartilhados, promover uma réplica atualizada e isolar o escritor anterior. Ao preparar a segunda origem, use as imagens identificadas em `release.env` e o mesmo estado de homologação. Rodar o instalador de banco em outro host criaria um segundo banco independente.

O comando `smoke.py` valida o certificado e o SRI do SDK, envia quatro conversas autenticadas, repete cada turno, confere o histórico e testa a leitura por outro usuário. A variável `ORIGIN_PORTS` aceita duas portas locais quando há túneis para duas origens usando a mesma autoridade certificadora de ensaio. `check-standby.sh` pausa apenas a réplica do projeto privado e mede a retirada e o retorno da prontidão. Os testes de navegador usam o SDK servido pela origem e uma sessão curta de um tenant sintético.

Na Edu, `scripts/ha/verify-edu-restore.sh <revisão>` faz um dump da produção e valida a migração em um contêiner isolado. A variável opcional `RESTORE_SERVER_IMAGE` seleciona o digest do servidor a validar. Para ativar imagens previamente verificadas, o script normal de release aceita `RELEASE_SERVER_IMAGE` e `RELEASE_WEB_IMAGE` com os dois digests disponíveis no Docker local. O backup e as imagens de reversão ficam em `/root/ops-backups`. Antes de uma virada pública, confirme também a cópia externa recuperável dos dados comerciais no destino aprovado pelo proprietário.

A FKB1 também atende `support-ai.pontes.uk:443` em loopback com um certificado Cloudflare Origin CA válido até 27/11/2027. A chave fica no próprio host. O Nginx encaminha o tráfego local aos contêineres da bancada. O pacote de imagens para a FKB2 está em `/opt/support-ai-private/peer/` na FKB1, com os digests e o SHA-256 do arquivo OCI. Na Edu, as mesmas imagens passaram pela verificação de release e pela comparação dos arquivos do SDK. Em 27/11/2026 a Edu ainda servia a versão pública 0.3.0 e a chave de operação ainda precisava ser habilitada na FKB2.
