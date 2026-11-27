# Operação do Support-AI em duas origens

Os comandos abaixo preparam o Support-AI em rede privada. Use credenciais, banco, filas e conectores sintéticos durante a homologação. A entrada pública dos oito produtos continua na Edu até o aceite global.

## Publicação

1. No checkout da revisão de release, defina `DOMAIN` com o hostname comercial e `REGISTRY_PREFIX` com o repositório privado das imagens. Execute `bash scripts/build-origin-images.sh`. Guarde os dois valores de `SERVER_IMAGE` e `WEB_IMAGE` que o comando imprimir, incluindo os digests. Guarde também o par anterior para reversão.
2. Configure em cada origem um arquivo privado apontado por `SERVER_ENV_FILE`. Use os nomes de ambiente do servidor no Compose de produção. Configure `DATABASE_URL` para o primário PostgreSQL e `REDIS_URL` para o primário Redis, ambos por endpoints estáveis, autenticados e cifrados, com validação de certificado. Use o mesmo conjunto de chaves da aplicação nas duas instâncias do mesmo ambiente. O worker está embutido em cada API. O Compose das origens só publica portas em loopback.
3. Disponibilize a extensão pgvector nos servidores PostgreSQL e habilite `vector` no banco do suporte. A partir da rede privada, aplique o schema com a imagem de servidor escolhida e uma credencial de migração. Passe a conexão em um arquivo protegido contendo `DATABASE_URL`.

   ```sh
   docker run --rm --env-file "$MIGRATION_ENV_FILE" "$SERVER_IMAGE" node ops/migrate.mjs
   ```

   Para adotar um banco anterior ao controle de versões, restaure primeiro o backup em um banco separado e confira a revisão que executou os SQLs. Para a instalação verificada em `be3d77a93732`, acrescente `--baseline-be3d77a93732` na primeira execução. O comando confere os hashes conhecidos e marcadores do schema antes de cadastrar o histórico. Bancos novos executam os SQLs. Uma transação e uma trava do PostgreSQL protegem o conjunto inteiro.
4. Com as variáveis exportadas, execute `bash scripts/activate-origin.sh` em cada FKB. Pelo túnel com o host e o certificado corretos, confira a página, os bytes do SDK e `/api/ready`. A rota de prontidão grava no PostgreSQL e aguarda um job sintético na fila do chat. Os resultados ficam em cache por até cinco segundos. A sonda não chama o modelo.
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
