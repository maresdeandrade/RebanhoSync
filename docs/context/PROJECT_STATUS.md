# Project Status — RebanhoSync

Atualizado em: 2026-12-02
Baseline integrada confirmada: `main@695836909aa27ea3f72b3c92d07cb0a5bd9d2efb` (#321; consolidação do Grupo B). #303 e #304 seguem integradas; a publicação produto–classe tem evidência própria. J04/Bloco 1 e a entrega local de identidade, equipe e recuperação de senha continuam posteriores à baseline, sem integração remota.
Fase atual: **Fase 24 — Release Hardening / Scale Readiness (F24.5 CLOSED / INTEGRATED; F24.6 ACTIVE; F24.6A1 CLOSED / INTEGRATED no escopo certificado)**.
Próxima fase de desenvolvimento: **Fase 24 — mantida; nenhuma próxima frente definida nesta consolidação documental.** Implementação, curadoria e publicação produto–classe encerradas; sem nova fase ou certificação automática.
Baseline histórica de fechamento da F24.2 (não descreve a publicação técnica de 20/11/2026): `main@41ffd254251bdcbf7ce440da9431ada2dfeaf993`; `REMOTE_INTEGRATION_BASELINE = VERIFIED`; `PRODUCTION_BACKEND = NOT_PROVISIONED`; `PRODUCTION_DATA = NONE`; `SANITARIO_V2 = EXTERNAL_BLOCKED`.
Baseline auditada para o closeout da F24.3: `main@ddd1ba3c2a5fb8055027723c0b9b3c83abe449d5`; `REAL_PROCESS_KILL = NOT_PROVEN`.
Baseline auditada da F24.4A: `main@fd746a2b73946f5609afd1b23575a94e4346d115`; `REAL_MULTI_DEVICE = NOT_PROVEN`.
Baseline auditada da F24.4B: `main@dcece696deb1f7aa81cf5a0941aec9257239c317`; `REAL_POSTGRES_CONCURRENCY = NOT_PROVEN`.
F24.4C encerrada pelo PR #169, merge em `main@3b7ac50ed878d8d8d4b88874ad98c9d98816149b`, em 2026-09-27; `REAL_POSTGRES_STATE_CONCURRENCY = PROVEN`; `LOCAL_EDGE_RLS_POSTGRES_E2E = PROVEN`.
F24.4D integrada pelo PR #170 em `main@79d2a8fce0de08583ead1b8a5bee0e1b43865cae`, em 2026-09-29; `PLAYWRIGHT_MULTI_CONTEXT_HARNESS = PROVEN`; `STATE_WINNER_AUTHORITY = SERVER_REVISION_CAS`; `CLOCK_SKEW_BEHAVIOR = CHARACTERIZED_FOR_CRITICAL_SYNC_PATHS`; `REAL_PHYSICAL_MULTI_DEVICE = NOT_PROVEN`.
Baseline auditada de abertura da F24.4E: `main@4bfae54612be67ef5bb2502e4d79862c3517baf9`; a `main` avançou 12 commits após o PR #170 somente na trilha de publisher/certificação do Sanitário v2, sem tocar os contratos de sync/conflito da F24.4.

## Objetivo

Registrar o estado vivo do produto em formato curto. Este documento não substitui o [roadmap](../product/ROADMAP.md), o [plano ativo](../review/ACTIVE_PHASE_PLAN.md) nem o [handoff técnico](../review/CURRENT_PHASE_HANDOFF.md).

A F24.2A–F24.2E estão fechadas no
[closeout autoritativo](../review/F24_2_CLOSEOUT_AND_REBASELINE.md). A F24.3 também está
formalmente encerrada no
[closeout F24.3](../review/F24_3_CLOSEOUT_AND_NEXT_PHASE_PLAN.md): farm-aware replace,
reconciliação de fazenda não ativa, recovery `UNKNOWN`, retry/429/reconnect e restart lógico
com fila heterogênea foram certificados. Kill real de processo/browser permanece
`NOT_PROVEN` sem bloquear esse fechamento.

## Referência arquitetural operacional

O [Mapa Oficial de Fluxos e Contratos](../architecture/OPERATIONAL_FLOWS.md) é a referência arquitetural canônica dos fluxos operacionais. Código e migrations ativas mantêm precedência factual; os resumos deste `PROJECT_STATUS.md` registram estado e contexto, mas não redefinem contratos do mapa.

## Estado atual

**Fundação de Contas Comerciais — candidata local, 02/12/2026:** commit `6df2559d5d2ebfaf9d1548892ac03f98951e4d26` em `codex/commercial-accounts-foundation`, originado da baseline `218add678eeb25114f4ec9f140668bfb1d4eb46a`. A fundação separa identidade Auth, membership operacional e responsabilidade financeira; vínculo de fazenda exige aprovação de owner, transferência exige aceite do destinatário, e a contagem de animais ativos é derivada sem materialização. O harness comercial e o validador funcional Supabase passaram em ambiente local descartável; o validador aplicou 89 migrations. Verification gate do commit comercial: **READY**. Sem pagamentos/cobrança, bloqueio por inadimplência, migration remota, push, PR ou merge até este registro.

**Atualização posterior — COM-01 integrado em 03/12/2026:** a PR [#322](https://github.com/maresdeandrade/RebanhoSync/pull/322) foi integrada em `main@3a02290b05572062fe4e25345e8ab0201c424243`. A entrada imediatamente acima permanece como snapshot do estado anterior, de 02/12; a integração no Git não comprova aplicação de migration ou deploy remoto.

**COM-02 — capacidade de contas comerciais, candidata local em 06/12/2026:** branch `codex/commercial-capacity-com02`, rebased sobre `main@4876ec43c7b9225187545c07b04a705f3c945cfe`; o `range-diff` confirmou equivalência funcional 1:1 com o candidato anterior. A migration adiciona capacidade contratada nullable e versão CAS; contagem, saldo, excedente e status são derivados, e exceder o limite não bloqueia nem altera fatos pecuários. A RPC administrativa valida superadmin, versão esperada, identidade idempotente e auditoria append-only. O harness PostgreSQL COM-02 e a validação funcional Supabase em stack local isolada passaram; o baseline funcional aplicou exatamente 91/91 migrations e concluiu as etapas, incluindo admissão sanitária V3, replay e sync-batch real. Uma execução isolada anterior falhou na admissão V3 com `{"message":"name resolution failed"}`; a validação funcional posterior passou nas cinco etapas. A causa da falha histórica permanece não confirmada e não foi atribuída à COM-02. Verification gate: **READY**. No momento deste registro, ainda não havia sido executado push, PR, merge, migration remota ou deploy para COM-02.

**Identidade, gestão da equipe e recuperação de senha — Fases 1–4, 01/12/2026:** o candidato local `codex/phase3-password-reset@5efe7103750a5464948171fffb14477ffd76eaa5` consolida quatro commits: Fase 1 `a8a3ad36`, Fase 2 `6f0c5556`, correção RLS `9e5436ca` e Fase 3 `5efe710`. A Fase 4 foi de integração e validação, sem novo código. A instalação Supabase limpa e isolada aplicou as 87 migrations em ordem; passaram 26 testes SQL de membros/convites, 1 teste RLS com JWTs reais e 27 testes React/Auth. O E2E local com Auth e Mailpit validou recuperação, callbacks inválidos/reutilizados, isolamento das sessões A/B e preservação da identidade offline, IndexedDB e operações pendentes. Em stack local separada, o controle positivo aceitou OTP válido; com TTL de 60 s e espera de 75 s, o Auth rejeitou o expirado com `otp_expired`, sem sessão e sem alteração de senha. Verification gate: **READY**. Essas evidências são locais: SMTP e URLs de Auth de produção não foram homologados. Até este registro, não houve push, PR, merge, aplicação remota de migrations ou deploy deste pacote.

**J07 — Validação da Importação V2 — 27/11/2026:** a entrega está na PR
[#312](https://github.com/maresdeandrade/RebanhoSync/pull/312), na branch
`codex/j07-collective-import`.
O commit J07 `88eadbd841cefc06f087bceb6a7e5ed13d8c05ed` corrigiu ordenação genealógica,
unicidade local normalizada, reconciliação por operação exata e contagem elegível de lotes.
A reprodução sintética preservou os registros válidos anteriores e confirmou 31 animais,
quatro lotes e quatro pastos na Fazenda Horizonte, totalizando 100 hectares. Persistência
local por chunk e aplicação após reconexão foram demonstradas. Os fluxos não criam Eventos
artificiais para cadastro ou origem cadastral como `compra`.

No mesmo período, a [PR #311](https://github.com/maresdeandrade/RebanhoSync/pull/311),
`fix: clarify farm setup and synchronization status`, foi integrada pelo merge
`e49be5722e36c9379c3d4b00c43f4021d9864ea2e4`. A #311 tem escopo separado de apresentação
de configuração da fazenda e sincronização; não faz parte do patch J07 nem altera
gênese, migrations, RLS, RPC ou sync-batch da Importação V2.

Os testes focados J07 e a correção pontual posterior passaram em 51 + 15 testes
especificamente aplicáveis; `git diff --check` passou e a CI obrigatória passou no HEAD
`2d85fea61a1463b6a4e20a09439388aa4817856f`. A branch recebeu localmente a main que inclui
a #311; o novo HEAD combinado ainda precisa de CI após publicação.
A proteção de unicidade normalizada permanece local/transacional e escopada por
`fazenda_id`; colisões normalizadas concorrentes entre dispositivos não têm garantia
remota demonstrada. Cold start totalmente offline não passou: o app shell não estava
disponível sem rede, por isso PWA/service worker não foram implementados e a limitação
fica para J29. A PR #312 permanece aberta e não integrada; somente a main foi mesclada
localmente à branch para resolver os conflitos. Não houve deploy, mudança remota de
migrations/RLS/RPC ou início da J08.

**P2-01–P2-05 — revisão pré-merge, 27/11/2026:** a [PR #311](https://github.com/maresdeandrade/RebanhoSync/pull/311)
foi integrada em `main` pelo merge `e49be5722e36c9379c3d4b00c43f4021d9864ea2e4`.
No head da revisão `4afad9ea`, `Required validation` e `Fill PR description` passaram.
A fixture do teste `AnimalEditarDelete.test.tsx` passou a fornecer contexto de autenticação
e ownership e aguardar a inicialização assíncrona; o teste focal passou (1/1), assim como
ESLint focal e `git diff --check`. A ausência de E2E integrado que gere `ERROR` pela fila
permanece uma limitação explícita; não houve nova reprodução desse cenário. Essa evidência
pertence ao escopo P2/#311, não certifica a fila como um todo e não amplia a validação J07.

**Preparação de integração — 21/11/2026:** a main remota foi confirmada em `157376d9`,
sem divergência de commits com a baseline da worktree J04. Código, migrations e testes
mantêm os hashes do gate local anterior; documentação ativa e cinco capítulos do
[Guia do Usuário](../manuals/USER_MANUAL_INDEX.md) foram reconciliados ao pacote.
O inventário remoto somente leitura confirmou as 83 migrations anteriores e ausência
das duas migrations J04/Bloco 1. As duas já estão no banco local persistente, sem reaplicação.
A entrega prepara commits locais e texto de PR; não executa push, merge, deploy nem J06.
[Inventário e validação da integração](../review/evidence/BLOCK1_INTEGRATION_20261121.json).

**Bloco 1 J01–J05 — validação local de 20/11/2026:** patch sobre
`codex/j04-invites-members-auth@157376d9`, preservando a J04 não commitada. Foram
corrigidas a autoridade das flags no PostgreSQL, gravações desatualizadas de metadata,
persistência de perfil ausente, erros estruturados, silêncio inválido, validação de área,
coerência do onboarding e apresentação financeira por papel. Evidência focal: 95 testes,
29 testes SQL, concorrência em duas conexões, baseline em banco descartável e Chromium
desktop/mobile. Matrizes/evidências permanecem em `.work/block1/` da worktree J04.
As duas fazendas das jornadas e seus dados foram preservados; nenhuma J06 iniciada.
Tema Sistema dinâmico, proteção geral de rascunhos e melhorias de UX continuam pendentes
não bloqueantes deste recorte. As migrations J04 e `20261121023104` estão somente locais;
não houve push, merge, deploy ou aplicação remota. Isso não amplia homologação do produto.

**Consolidação de 20/11/2026:** núcleo operacional integrado e contrato produto–classe publicado tecnicamente em produção; as cinco migrations sanitárias previamente pendentes foram aplicadas remotamente pelo fluxo normal após dry-run, comparação de caminhos e validações focais. O produto permanece em desenvolvimento, sem homologação operacional ampla declarada. As fases F12–F23 e os recortes encerrados de F24 não são reabertos por clientes legados inexistentes. Preservação de fatos, pendências reais, isolamento e recuperação continuam obrigatórios.

- **#295–#300 integradas:** P33/contrato v14, fixtures históricas, upgrades de telemetria/fontes e correções de Agenda/seleção B19. A antiga pendência de P33 foi superada.
- **#302 integrada** em `175e9dee`: Protocolos da Fazenda, monitoramento ON/OFF, avaliações factuais e correções append-only, controle estratégico 5-7-9/5-6-9 e unicidade transacional de Agenda. Junho permanece contextual. Gate completo do head integrado: 5.481 aprovados/61 ignorados, lint/build/Fallow obrigatório aprovados; 232 diagnósticos TypeScript preexistentes registrados, sem regressão identificada naquela comparação.
- **#303 integrada** em `b6b2296a`: consolida o incremento sanitário de produto opcional compatível, dose planejada condicionada à aplicabilidade, demanda original/restante após execução parcial e indicadores que distinguem consumo/perdas desconhecidos de zero. [PR #303](https://github.com/maresdeandrade/RebanhoSync/pull/303) integrada, com CI obrigatório aprovado no head `2dcdded1`; validação local focal: 79 testes, TypeScript e gates documentais aprovados.
- **[#304](https://github.com/maresdeandrade/RebanhoSync/pull/304) integrada e publicada:** 39 produtos comerciais ativos preservados, 33 classificados, 37 associações ativas e oito classes aprovadas; 13/13 itens e 4/4 grupos com produtos disponíveis. Os seis produtos fora da taxonomia continuam comerciais, sem impedimento cadastral. Fonte da classificação: `sanitario_produto_class_links_v2`, N:N persistente e pull-only, com Dexie v37.
- Migrations `20261116010000`, `20261120045339`, `20261120090000`, `20261115150000`, `20261116033209`, `20261116033214`, `20261116170000` e `20261116211358` estão aplicadas no remoto pelo fluxo normal; não havia pendência entre Local e Remote no inventário pós-push de 20/11, anterior às duas migrations J04/Bloco 1. `sync-batch` v31 permanece ativa com JWT e não foi redeployada. Catálogo produto–classe preservado: 37 vínculos; agendas/eventos remotos preexistentes foram preservados (7 agendas criadas em 20/10 e 3 eventos sanitários em 21/10). [Reconciliação e evidências](../review/CURRENT_PHASE_HANDOFF.md#reconciliação-backend-e-j01--20112026).
- J01 local executada via Chromium contra `http://127.0.0.1:54321`, sem criação de fazenda: primeiro acesso, validações, cadastro sintético, login, logout, bloqueio de rota protegida e viewports 1440/390 passaram. Recuperação de senha não está exposta na UI; o cenário remoto/produtivo de recovery permanece não executado.
- O inventário de backend de 13/11 abaixo é histórico e foi superado neste recorte pela publicação de 20/11; não deve ser usado para determinar migrations pendentes atuais.

**Reconciliação sanitária e CI — snapshot de 13/11/2026:** os PRs [#290–#294](../review/CURRENT_PHASE_HANDOFF.md#reconciliação-sanitária--snapshot-pós-294) estão integrados; #293 aposentou `sanitario-reconcile` no código e #294 corrigiu a resolução do intervalo do CI manual. A validação global [43491293594](https://github.com/maresdeandrade/RebanhoSync/actions/runs/43491293594), em `f543bb6b`, terminou com 4.138 testes aprovados, um falho e 59 ignorados; a falha P33 compara evidência histórica v13 ao contrato atual v14. O patch local de teste passou 8/8, mas não substitui a repetição do CI sobre código integrado. No inventário remoto de 13/11, o projeto `zqloazqzhwauamcejmuz` tinha 65 migrations, `sync-batch` v29, `sanitario-reconcile` v5 e gates desligados; o dry-run listou as dez migrations pendentes. **Backend não reconciliado; nenhuma implantação ou ativação foi comprovada.**

**Central Sanitária — #273/#275/#277–#287 CLOSED / INTEGRATED (11/11/2026):** A PR #285 retirou a geração automática de Agendas e habilitou o caminho de execução factual V3 dentro dos limites do contrato; a #286 integrou a triagem proativa por fazenda, janelas temporais e expansão paginada; a #287 integrou seleção individual e coletiva e confirmação explícita com writer manual/Dexie. A aba inicial do menu `Sanitário` é **`Triagem sanitária`**, sem exigência de seleção prévia de animal, lote ou protocolo, com períodos de 30/60/90 dias ou personalizado, filtros, indicadores do recorte e da fazenda, grupos por protocolo/item e detalhes paginados. O planejamento revalida elegibilidade e data antes da criação da Agenda; triagem e prévia não escrevem, e Agenda não comprova execução. As demais abas são `Agenda sanitária`, `Histórico sanitário`, `Catálogo sanitário` e `Conformidade`. [Manual operacional](../manuals/screens/SANITARIO.md#central-sanitária-e-filtros) e [merges/evidências](../review/CURRENT_PHASE_HANDOFF.md#central-sanitária--integrações-até-287). Integração de código não comprova homologação V01 real, convergência remota, aprovação regulatória universal ou rollout; F24.7/F24.8 e GATE-03 preservam seus critérios próprios.

**B02/A05 — CLOSED / INTEGRATED pelo [PR #274](https://github.com/maresdeandrade/RebanhoSync/pull/274):** merge `0673a9747cf6e45bd6da4c368f4722c4572cd49d`; comando neonatal durável e destino efetivo de desmame integrados. As 59 provas locais registradas mantêm transporte simulado; integração não certifica kill real, dispositivos físicos ou convergência remota. As referências anteriores a integração pendente foram superadas.

**C06 — gesto heterogêneo CLOSED / INTEGRATED:** [relatório atualizado](../review/SANITARIO_C06_GESTO_HETEROGENEO_20261030.md#estado-integrado--atualização-de-08112026), PR #260, merge `8de882df`. Os 9/9 cenários de planejamento permanecem evidência histórica, sem reexecução; o fechamento técnico consolidado #259–#262 não equivale à certificação completa F24.7.

**F24 integrada — #270, merge `0206d64a`:** A + A05 + correções Fallow; óbito factual com consequências condicionais nas Agendas e preservação de recibos. FULL local 5.332 PASS/92 skipped; CI remoto 5.350 PASS/74 skipped, lint/Fallow/build/gates aprovados. B2 0→74, 65→74 e 72→74 encerrado no ambiente descartável, incluindo migrations 73/74. [Evidências, pendências e limites](../review/CURRENT_PHASE_HANDOFF.md#f24-integrada--pr-270). Três deltas funcionais locais e uma evidência UX preservados; versões antigas não serão transportadas. Rollout exige schema V3 → Edge compatível → frontend, autorização própria e gates OFF até decisão específica. TypeScript/Deno herdados e skips explícitos; não se certificam F24.7/F24.8, implantação ou operação habilitada.

**Snapshots anteriores:**

**Entregas integradas até #265 — 01/11/2026:** [GTA/CAS #264](https://github.com/maresdeandrade/RebanhoSync/pull/264), merge `56dbe1b1`, encerra funcionalmente o recorte de registro factual/avisos (`ACCEPTED_INTEGRATED`). [Sanitário V3.1/V3.2 #265](https://github.com/maresdeandrade/RebanhoSync/pull/265), merge `23893a97`, integra fundação, execução por subconjuntos, efeitos/leitores e recuperação offline. `Required validation` e descrição aprovados nos dois heads integrados. [Consolidação e fronteiras](../review/CURRENT_PHASE_HANDOFF.md#entregas-integradas-até-os-prs-264-e-265--01112026). O incidente das gestures originais é independente; não há autorização de recuperação, nova certificação F24.7 ou ativação de produção derivada desses merges.

**Pesagem neonatal — [PR #257](https://github.com/maresdeandrade/RebanhoSync/pull/257), merge `c752c9a2` (29/10/2026):** salvar ou reabrir a ficha inicial não cria uma nova pesagem. A correção preserva o primeiro peso registrado; nova medição usa Registrar > Pesagem e alteração do peso inicial exige correção factual explícita. A pendência A05 correspondente foi superada nesse recorte; demais problemas de Reprodução/óbito não são encerrados por esse PR.

**C02/F6 — encerramento cadastral/documental consolidado (29/10/2026):** 39 cadastros ativos/aprovados para catálogo; 288 campos confirmados, 283 representados, cinco sem representação estruturada suficiente. Aplicação de 43 linhas técnicas/documentais, zero updates e replay com 85 skips; não houve promoção operacional. As 19 divergências/retenções regulatórias e 44 lacunas estão individualizadas, sem bloqueio global de cadastro ou consulta. [Fechamento e recibos](../review/SANITARIO_V2_C02_F6_ENCERRAMENTO_CONSOLIDADO_20261029.md). A segurança Dexie v34/proveniência por regra/zero por finalidade foi integrada pelo [PR #258](https://github.com/maresdeandrade/RebanhoSync/pull/258), merge `8e89a5bd` (29/10/2026). O [relatório de integração definitiva](../review/SANITARIO_V2_C02_F6_INTEGRACAO_DEFINITIVA_20261029.md) preserva o snapshot anterior ao merge; habilitação operacional C07, implantação e validação do alvo continuam separadas e exigem autorização própria. Nenhuma implantação/ativação foi executada por esta atualização documental. Os parágrafos F6–F9 abaixo preservam o estado histórico de 25/10, anterior à aprovação cadastral e ao fechamento atual.

**Sanitário V2 — integração pública F6–F9 CLOSED / INTEGRATED (25/10/2026):** PR [#244](https://github.com/maresdeandrade/RebanhoSync/pull/244), merge `0e7f5137a865f2671d035e51d624609a563e441e`, confirmado na `origin/main`. Integra oito arquivos: seis originais da integração pública, registro do preparador no Fallow e teste de closure; inclui as correções de rejeição antecipada de candidatos fora do F6 e de manifests temporários nos testes. [Required validation](https://github.com/maresdeandrade/RebanhoSync/actions/runs/40215999700) e [PR description](https://github.com/maresdeandrade/RebanhoSync/actions/runs/40215999663) passaram no head `00f42b6`. O último CI foi incremental, com 6/6 testes de closure; build skipped, sem certificação de regressão global por esse run.

A publicação F9 é um fato histórico distinto do merge: o [recibo público](../review/evidence/SANITARIO_V2_F9_PUBLIC_RECEIPT.json) registra 39 inserções, zero UPDATE/skip/reject e total de 42 produtos após a operação. O [resumo F6–F9](../review/SANITARIO_V2_F6_F9_PUBLIC_SUMMARY.md) preserva a proveniência histórica. Produtos importados continuam `precisa_validar`, sem aprovação operacional, e três candidatos ficaram retidos. Não houve consulta ao Supabase, importação ou nova publicação neste fechamento. O Sanitário V2 inteiro não está encerrado: [continuidade e proposta delimitada](../review/CURRENT_PHASE_HANDOFF.md#sanitário-v2--continuidade-pós-f9--25102026) e [pendências](../review/OPEN_REVIEW_ITEMS.md#sanitário-v2--pendências-pós-f9).

**Avanço posterior material ao handoff:** PR [#245](https://github.com/maresdeandrade/RebanhoSync/pull/245), merge `20fd5c6fbd7cfbccf1d3db1446cf8a8e3fd60aaa`, integra proteção da seleção pendente de fazenda no `AuthProvider` e isolamento de leitura/comandos/writers de Insumos. [CI #245](https://github.com/maresdeandrade/RebanhoSync/actions/runs/40217452023) passou, incluindo testes e build. Essas proteções já estão implementadas; a certificação sanitária integrada com provider e backend real continua proposta separada, sem prova derivada apenas desse merge. F9 e a fase macro F24 permanecem no estado acima.

**F24.6A1 — certificação concluída / fechamento administrativo (13/10/2026):** `RECONNECT_1K = CERTIFIED` em `main@869f006679827f3baddb0afed3c3cbf22e976fa5`: smoke aprovado, 5/5 runs sequenciais de 1.000 gestos, 1.000 animais, duas fazendas 500/500, warm, agenda vazia; mediana 146,46s. ACKs, fila/obrigações zeradas, isolamento, convergência, revisão única e cleanup comprovados no [relatório único](../review/F24_6A1_RECONNECT_1K_CERTIFICATION.md), com evidências versionadas e hashes auditáveis. Baseline E1/E2 e falhas anteriores preservadas; sem repetição do benchmark nesta publicação.

Fechamento integrado pelo PR #200 (`99a421713abb0401f58bb9f8edfad38b5777758c`): **`F24.6A1 = CLOSED / INTEGRATED` somente no envelope reconnect 1k certificado**. A medição permanece referenciada a `main@869f006679827f3baddb0afed3c3cbf22e976fa5`; o merge e o head atual não alteram o escopo do resultado. F24.6 continua ACTIVE. Os riscos de certificação local, heap amostrado, n=5 e causa interna do primeiro 502 permanecem registrados.

**F24.6A1-H — snapshot histórico substituído (12/10/2026):** PR [#196](https://github.com/maresdeandrade/RebanhoSync/pull/196) `MERGED` em `6cf239fddf6a33249dbba8ce99de180e1772280e`, head integrado `694f4921d96b4acc7c07eb347d68c2d69e98c6ed`. Patch C+D, remediações Fallow G1/G2 e compatibilidade Vitest G5/G6 integrados. CI incremental [38162109877](https://github.com/maresdeandrade/RebanhoSync/actions/runs/38162109877) e gate completo [38162234927](https://github.com/maresdeandrade/RebanhoSync/actions/runs/38162234927) aprovados; gate completo com build, cleanup, 431 arquivos/3644 testes aprovados e 3 arquivos/59 testes skipped. Os quatro testes de performance executaram seus dez casos. F24.6 permanece ACTIVE; `RECONNECT_1K = NOT_CERTIFIED`, ganho geral de latência/memória NOT_PROVEN.

**Snapshot operacional anterior à integração do PR #200 — HISTORICAL_CORRECT / SUPERSEDED:** Baseline operacional observado: `origin/main@cd1855dba81f06c4b49ce29621af5cc20573cae9`. O avanço após #196 é o PR #197 (`605cec2`), restrito a UI de reprodução/parentesco e tsconfig; não altera C+D, testes pós-ACK ou harness. Baseline histórica E1/E2 continua `3b3bc96db331c2917167cf8370024332f505d9f7`; séries, parâmetros, hashes e relatórios históricos preservados. Próxima execução: preparar o harness para adoção explícita do baseline integrado e retomar reconnect 1k conforme o plano no handoff; nenhum benchmark executado em H.

**F24.6A1-E2 — snapshot histórico anterior à integração (SUPERSEDED):** [Seed e comparação A/B](../review/F24_6A1E2_SEED_DIAGNOSIS_AND_AB_COMPLETION.md) = `READY_FOR_REVIEW`. Série independente do patch final: 5/5 originais e 5/5 otimizados, 100 gestos/duas fazendas, todos íntegros. Medianas: 4.550.194→287.621 bytes, 5200→300 linhas, 16.825,40→16.097,00ms; requests/pulls preservados e intervalos de latência sobrepostos. Instrumentação somente no harness, fontes funcionais e 93 arquivos anteriores preservados. Causa do seed antigo LIMIT_NOT_PROVEN; perda de diagnóstico do wrapper corrigida e prova artificial de captura aprovada, sem atribuir quota real. Probes pequenos e sete checks funcionais PASS; ambiente próprio removido, compartilhado inalterado. Reconnect 1k NÃO CERTIFICADO; sem otimização adicional ou integração autorizada. Checagem final: origin/main avançou para 35df487c2b21b3e98fc27fdd255cf82b80748140 (PRs #193/#194, somente layout Registrar); HEAD e benchmark preservam baseline fixa 3b3bc96d, sem impacto nos módulos exercitados.

**F24.6A1-E1 — snapshot anterior:** [Implementação restrita pós-ACK](../review/F24_6A1E1_POST_ACK_REFRESH_IMPLEMENTATION.md) = `PARTIAL / BLOCKED_WITH_REASON`. Dois módulos funcionais alterados; 148 testes focados e sete checks com dois clientes reais PASS, inclusive reabertura após fechamento durante o pull. Patch final: 1/5 runs originais e 2/5 otimizados de 100 gestos completos; original 2 falhou durante seed com BROWSER_OPERATION_FAILURE, antes do workload, sem causa capturada. Não substituído por retry. 5200→300 linhas e ~4.55MB→0.288MB nas amostras completas, requests/pulls preservados; sem ganho geral de latência declarado. Cinco amostras por variante ainda não comprovadas; 1k/10k não executados. Três ambientes locais próprios removidos, compartilhado/artifacts antigos preservados. Pendente diagnóstico sanitizado do seed e comparação final completa. Histórico de abertura/caracterização abaixo não substitui essa decisão.

F24.6A0-B: `F24_6A0_BACKEND = READY_FOR_P0_BENCHMARKS`. [Backend local isolado certificado](../review/F24_6A0B_ISOLATED_LOCAL_BACKEND_CERTIFICATION.md) com 60 migrations, schema/RLS/Auth/PostgREST/Edge verificados, probes pequenos de pull/reconnect aprovados e cleanup confirmado. Banco compartilhado com 54 migrations preservado. [F24.6A1](../review/F24_6A1_P0_LOCAL_BENCHMARK_CHARACTERIZATION.md): PARTIAL / BLOCKED_WITH_REASON. IndexedDB/fila 60/60; reconnect 100 gestos 5/5, 1k 4/5 com ACK_NOT_CONFIRMED no quinto run; 10k não executado pelo gate. Cleanup e preservação do compartilhado verificados. Não há capacidade geral declarada nem otimização autorizada. [F24.6A1-D](../review/F24_6A1D_ACK_AND_READ_AMPLIFICATION_DIAGNOSIS.md): diagnóstico PARTIAL; reprodução limitada parou em 240s após 836 ACKs, sem falha de ACK reproduzida; pulls inline consumiram 54.72% do prefixo e 99.8% das linhas em snapshots comparáveis eram equivalentes. Causa original LIMIT_NOT_PROVEN; sem otimização ou 10k. [F24.6A1-E0](../review/F24_6A1E0_POST_ACK_REFRESH_OPTIMIZATION_DESIGN.md): READY_FOR_IMPLEMENTATION somente para desenho C+D de UPDATE observacoes único, merge dirigido de animais e transação conjunta com agenda integral; nenhuma implementação nesta etapa.

**Transição vigente — 09/10/2026:** F24.5 CLOSED / INTEGRATED pelo PR #190, merge `4b1c46696c137ae3ec6a24626123804709bcb37c`. A [certificação F24.5E](../review/F24_5E_INTEGRATED_OBSERVABILITY_CERTIFICATION.md) preserva retenção remota comprovada, G09 PROVEN e limites de evidência. F24.6 ACTIVE; F24.6A — Performance / Scale Baseline. O [contrato F24.6A0](../review/F24_6A0_BENCHMARK_REBASELINE_AND_HARNESS_CONTRACT.md) fixa o benchmark em `main@3b3bc96db331c2917167cf8370024332f505d9f7`, após inspeção da PR #191. Capacidade de escala ainda não declarada; nenhuma otimização de produto ou operação remota autorizada nesta abertura.

**HISTORICAL_CORRECT / SUPERSEDED — transição em 06/10/2026:** F24.4/F24.4F CLOSED / INTEGRATED pelo PR #181,
`main@3da8c89a5dd8c2d793d8d34af749a68c9c81f59a`. A
[certificação F24.4F](../review/F24_4F_INTEGRATED_CERTIFICATION.md) inclui reconcile
de animais pós-ACK com outra fazenda ativa; garantias limitadas à matriz certificada.

F24.5 IN_PROGRESS; [F24.5A](../review/F24_5A_OBSERVABILITY_BASELINE.md)
READY_FOR_REVIEW, review documental APPROVED e pacote READY_FOR_COMMIT.
`OBSERVABILITY_BASELINE = ESTABLISHED`; F24.5A não está CLOSED/integrada.
[F24.5B](../review/F24_5B_STRUCTURED_DIAGNOSTICS_PLAN.md) é NEXT / READY_TO_START
lógico, sem implementação. Base limpa pós-F24.4F; pacote documental local na branch
`codex/f24-5a-doc-closeout`, sem novo SHA pós-F24.5A. Produção/rollout não autorizados.

**HISTORICAL_CORRECT / SUPERSEDED — closeout integrado em 05/10/2026:** `F24_4E = CLOSED`, `F24_4E_INTEGRATION = COMPLETE`,
PR #178 `MERGED` em `main@bc84040d17e704b30df4c5f34f9d20337d54a631`.
Corrigida a regressão do guard Lote→Pasto na Edge e em migration forward-only versionada,
preservando bloqueio genérico Animal→Lote e `movement_v1`.
Builder 32/32, transporte 13/13, PostgreSQL 58/58 e baseline funcional 5/5 (run `3ea6b15c`)
passaram; Deno, lint focado e Fallow new-only passaram. Matriz e limites no
[closeout canônico](../review/F24_4E_CONFLICT_RESOLUTION_CONTRACT.md#14-closeout-local-da-f244e--05102026).
G2 permanece ACCEPTED_DEFERMENT; G6 vai para F24.5 e G7 para F24.4F. G4 é política de
resolução humana; G5 está resolvido no stale sanitário certificado, sem rollout.
`F24_4F = READY_TO_START`; `F24_4F_BASELINE = main@bc84040d17e704b30df4c5f34f9d20337d54a631`.
Este rebaseline documental não inicia F24.4F nem executa deploy ou migration remota.
Este status sucede as referências E IN_PROGRESS preservadas nos relatos abaixo.

RebanhoSync está em beta interno, com arquitetura offline-first e isolamento multi-tenant por `fazenda_id`.

Premissa ambiental autoritativa: `zqloazqzhwauamcejmuz` é
`REMOTE_DEVELOPMENT_INTEGRATION`, classe `DISPOSABLE_INTEGRATION`, com reset permitido. O
canal Vercel `Production` não representa produção operacional. Portanto,
`PRODUCTION_BACKEND = NOT_PROVISIONED`, `PRODUCTION_DATA = NONE`,
`ENVIRONMENT_ISOLATION = NOT_REQUIRED_PRE_PRODUCTION` e a criação F24.1C foi deferida. A
[F24.1D](../review/F24_1D_REMOTE_ACL_REHEARSAL.md) verificou o baseline remoto, o
`sync-batch` e, após a correção F24.1D.1, o `sanitario-reconcile` com matriz negativa, E2E
1/1 e replay. `F24.1_TECHNICAL = CLOSED`;
`F24.1_REPOSITORY_CLOSEOUT = PR_READY_FOR_REVIEW`; `F24.2 = CLOSED`;
`F24.3 = CLOSED`; `F24.4A = CLOSED`; `F24.4B = CLOSED`; `F24.4C = CLOSED`; `F24.4D = CLOSED`; `F24.4E = IN_PROGRESS`.

A [F24.4A](../review/F24_4A_CONFLICT_INVENTORY_CHARACTERIZATION.md) confirmou stale write
genérico, projeção fora de ordem, delete/update e autoridade implícita de relógio cliente como
gaps P1. Replay idempotente, ACK/reconcile, fazenda e ownership permaneceram preservados. Não
houve mudança de runtime, schema, migration, RPC, RLS ou ambiente remoto.

A [F24.4B](../review/F24_4B_CONCURRENT_EVENT_WRITES.md) separou replay técnico de causa de
domínio e confirmou que fatos ad hoc cross-device sem origem compartilhada são ambíguos.
Eventos legítimos semelhantes permaneceram preservados, e nenhuma deduplicação heurística foi
introduzida.

A [F24.4C](../review/F24_4C_STATE_CONFLICT_POLICY.md) adiciona revision autoritativa remota e
CAS por `expected_revision` somente para `UPDATE` de `animais`. Stale write retorna conflito
terminal, replay reutiliza identidade e cliente legado sem revision falha de modo fechado.
PostgreSQL real e o caminho local Auth → Edge → RLS → PostgreSQL foram comprovados.

A [F24.4D](../review/F24_4D_CROSS_DEVICE_CLOCK_AUTHORITY.md) certificou cross-device
offline/reconnect e autoridade de relógio sob harness Playwright com BrowserContexts isolados.
Foram comprovados: simetria de reconexão no CAS, replay idempotente de lost ACK, terminalidade
de conflito stale com nova intenção e convergência final via pull, farm switch isolado sem
contaminação e independência de clock do cliente no vencedor de estado (`STATE_WINNER_AUTHORITY =
SERVER_REVISION_CAS`). Clock skew afeta agendamento de retry local sem quebrar identidade,
sem reabrir conflitos e sem estagnação permanente após retorno do relógio à normalidade.
`REAL_PHYSICAL_MULTI_DEVICE = NOT_PROVEN`; `NON_ACTIVE_FARM_RECONCILIATION = NOT_TESTED`.

A [F24.4E](../review/F24_4E_CONFLICT_RESOLUTION_CONTRACT.md) está `IN_PROGRESS`. A `F24.4E1 — ANIMAIS_DELETE_TOMBSTONE_CAS` está `INTEGRATED` pelo PR #173 em `main@040c3c0605ff4f6ecabeedec1b28c5017455f6ac`. UPDATE e DELETE de `animais` usam CAS por `revision`; replay preserva identidade; stale mutation é terminal e exige reconciliation + nova intenção. O workflow `36869086650` comprovou 417/417 arquivos e 3401/3401 testes, incluindo 3/3 do E2E Auth → Edge → RLS → PostgreSQL. Na E1 não houve mudança de schema, migration ou RLS. A [F24.4E2](../review/F24_4E2_MOVEMENT_EVENT_STATE_CONVERGENCE.md) foi recertificada em 03/10/2026 após remediação B1/M1/M2/M3 sobre `400d7f17f9cf730fcd7bd841b28f590286906823`; a entrega foi integrada pelo PR #175 (`MERGED`) em 04/10/2026, no baseline atual `main@1456de00a8b19f555e99a3541394ec5cc97db797`: `F24_4E2_ANIMAL_TO_LOTE = CLOSED / INTEGRATED` e `F24_4E_G3_ANIMAL_TO_LOTE = RESOLVED`. A seção 18 preserva a recertificação e o snapshot pré-PR; o cabeçalho registra a integração atual. O fechamento anterior invalidado pelo review adversarial permanece histórico. As evidências técnicas abaixo pertencem à recertificação anterior. Inserts genéricos Animal→Lote são bloqueados na Edge e no banco; respostas separam identidade de transporte e receipt imutável; RECONCILE permanece protegido; replace é restrito à fazenda; conclusão exige snapshot de identidade/geração e instalação atômica dos resultados observados. Probes R1/R2/R3/R5/R6 passaram, com testes permanentes. Evidência: 122 testes em 13 arquivos, 57 PostgreSQL, 13 transporte autenticado, 12 digest, 12 BrowserContext nativos (E1–E10 e novo R2), baseline funcional 5/5, lint focado, Deno check e build. Typecheck app: 248 diagnósticos no baseline e no patch; zero novos. G3 está resolvido somente para Animal→Lote. Review, PR e merge/rebaseline desta entrega foram concluídos pelo PR #175; sem nova subfase ou início automático de outro item F24.4E. `REMOTE_DATA_CHANGED = NO`.

Os parágrafos F24.0–F24.1C anteriores mantidos abaixo documentam a sequência histórica; onde
classificam o mesmo project ref como produção compartilhada, prevalece o rebaseline acima.

A [baseline F24.0](../review/F24_RELEASE_READINESS_BASELINE.md) foi estabelecida sobre
`main@93c3d1dd8401488139454c69c2a6595ae46abaa5`. O fechamento é `READY WITH CAVEATS` para a
auditoria, não para produção: delta produtivo, gate final de RLS, offline prolongado e
performance permanecem `NOT_TESTED`; multi-device, recovery e observabilidade permanecem
`PARTIAL`; naquele snapshot, o Sync Sanitário v2 estava `EXTERNAL_BLOCKED` e fail-closed. O blocker foi fechado em 05/10/2026 conforme a recertificação abaixo; rollout continua não autorizado.

A [auditoria F24.1](../review/F24_1_PRODUCTION_MIGRATION_DELTA.md) verificou a proveniência
dos repairs e a reentrada preparou a migration forward-only `20260913232253` para reconciliar
table grants, function ACLs e defaults do owner `postgres`. Os caminhos repo puro e
staging-equivalente convergiram para fingerprints idênticos, com gates locais aprovados. A
F24.1A.1 separou o wrapper autenticado do wrapper backend do `sanitario-reconcile`; o fluxo
local real com `service_role` passou. `STAGING_PROJECT_REF` e `PRODUCTION_PROJECT_REF` são
`zqloazqzhwauamcejmuz`: `STAGING_PRODUCTION_BACKEND = SHARED`,
`ENVIRONMENT_ISOLATION = BLOCKED`, nenhuma migration foi aplicada remotamente e F24.2 não
foi iniciada.

A [F24.1B](../review/F24_1B_ENVIRONMENT_ISOLATION_TOPOLOGY.md) confirmou por inventário
read-only que não há staging isolado disponível. A topologia alvo é um novo projeto Supabase
dedicado em `sa-east-1`, PG 17, com Preview/Staging separado de Production. A baseline vazia
é `PARTIAL` por gaps declarativos de Auth hospedado, Storage `avatars`, `APP_ORIGIN` e
roteamento Vercel. `F24.1B = CLOSED`, `F24.1C = READY` somente para solicitar/provisionar o
ambiente com autorização explícita; produção e F24.2 permanecem intocadas.

O [preflight F24.1C.0](../review/F24_1C_STAGING_PROVISIONING_CONTRACT.md) fechou o contrato
de criação e reconstrução sem escrita remota. A baseline será materializada de
`main@93c3d1dd8401488139454c69c2a6595ae46abaa5`, com exatamente 49 migrations. A criação
do projeto e a definição literal do frontend origin ainda exigem autorização; F24.1D não está
pronta enquanto o staging não existir.

A **Fase 23 — Simulação Produtiva e Comercial (F23 V1)** foi concluída e integrada em `main` via PR #134 (merge commit `28ee328e92b3cbaf4876cca170eb80e561facafe`, PR head commit `f1beae045e95f6133b07dd60534aaa52f544b2ea`, baseline posterior `origin/main@28ee328e92b3cbaf4876cca170eb80e561facafe`), a partir da baseline unificada de abertura `origin/main@0ede06b277d256cd03abac6c4c26f23e49b5c2f0`. A entrega introduz a simulação produtiva/comercial read-only através do motor de cálculo puro `src/lib/simulation/productiveCommercialSimulation.ts` baseado na fórmula canônica `FATOS OBSERVADOS + PREMISSAS EXPLÍCITAS = CENÁRIO SIMULADO`. O motor reutiliza os contratos de pesagem (`observedWeightEvidence.ts`, `latestObservedWeight.ts`, `gmdCalculation.ts`), o contrato de conversão comercial (`commercialPricing.ts`), assegura peso factual explícito, premissas humanas explícitas sem defaults técnicos silenciosos, distinção estrita entre GMD factual observado e GMD assumido projetado (com proteção explícita contra sobrescrita acidental), peso vivo separado de peso de carcaça (`live_weight` / `carcass_weight`), custos com qualificação de cobertura explícita (`COMPLETE` vs `PARTIAL`) sem assumir custo zero para custos ausentes, break-even somente com cobertura completa, e comparação numérica Vender Agora × Manter sem recomendação ou autorização operacional. A UI dedicada `ProductiveCommercialSimulator.tsx` organiza a visualização em blocos rotulados com badges `OBSERVADO`, `PREMISSA` e `SIMULADO`, acessada via CTA contextual no detalhe do animal (`AnimalSimulacaoCta`) direcionando para a rota dedicada `/animais/:id/simulacao`. O ciclo é estritamente efêmero (zero tabelas, zero stores no Dexie, zero operações de fila, zero Eventos, zero Agendas, zero `state_*` novo e zero migrations). Status naquele fechamento: `TECHNICAL_CONVERGENCE = CLOSED`, `F23_V1 = CLOSED`, `B3 = PLATFORM_BLOCKED / FAIL_CLOSED`, `F24 = NOT STARTED`.

A Trilha D (UX/UI Rebaseline 2.0) foi integralmente executada e formalmente encerrada sobre `main@c2300d01d7cd6d71dcf89829a1cb2945146b96bb` (PRs #122, #125, #126, #127 e #128). O ciclo consolidou D0 (auditoria 360°), D1 (tokens semânticos e theme contract), D2 (shell e layout unificado), D3 (componentes estruturais canônicos), D4 (redesign dirigido de 9 páginas), D5 (responsividade, dark mode e acessibilidade) e D6 (regressão visual sistemática com zero regressões e fechamento verification-only). A iniciativa visual está formalmente encerrada e o foco retorna às trilhas funcionais/técnicas do roadmap (Fase 22+). Quaisquer melhorias adicionais de UX devem ser tratadas como demandas novas e independentes.

A Fase 17 foi concluída e integrada em `main@797f84d3aa49f424bf0b6ca013e416c61f24c41e`. A entrega inclui recomendações puras de qualidade/freshness de peso e revisão de Agenda vencida, com proveniência, convergência, cutoff, conflitos, limitações e não-autorização explícitos. Usa `eventos` + `eventos_pesagem` e `state_agenda_itens`, não persiste recomendação e não altera Evento, Agenda, `state_*`, Dexie, sync ou banco. Os testes focados, regressões proporcionais, lint e build registrados no fechamento passaram.

A Fase 18 foi concluída com inventário de 47 rotas ativas, 58 primitives/arquivos compartilhados, auditoria de tokens e CSS, sete documentos do Design System alvo e matriz de migração P0–P3. A inspeção autenticada cobriu Home, Animais, AnimalDetalhe, Registrar e Agenda em desktop/mobile e light/dark. O único P0 confirmado, no seletor de contexto do Registrar, foi corrigido por layout responsivo e revalidado em 390, 768 e 1024 px nos dois temas; **P0 aberto = 0**. Nenhum redesign amplo ou implementação da Fase 19 foi iniciado.

A Fase 19 foi concluída sobre `main@b07a1252a6436a413f9562a7f9079269cb49d026` com tokens reais de tipografia, superfície, elevação, overlay, branding, neutros e famílias semânticas; primitives estruturais compatíveis; `StateBanner`; aliases `PageHeader` e `FilterBar`; correção do drift de `components.json`; e consolidação responsiva do shell/navegação. A matriz autenticada cobriu Home, Animais, AnimalDetalhe, Registrar e Agenda em 390, 768, 1024 e 1440 px, light/dark. **P0 novo = 0** e a migração ampla da F20 não foi iniciada.

A Fase 20 foi concluída sobre `main@5dc7195e5b0d96eee74a9512317a2b30b9c21a58`. Home, Animais, AnimalDetalhe, Registrar e Agenda foram migradas incrementalmente para os padrões da F18/F19, preservando selectors, filtros, bulk, builders, validação, submit, Agenda e writers. A inspeção autenticada cobriu as cinco jornadas em 390×844, 768×1024, 1024×768 e 1440×900, nos temas claro e escuro, sem overflow estrutural; **P0 novo = 0**. Foram aprovados 65 testes focados, lint, build e os gates documentais de fechamento.

A Fase 21 foi encerrada com `operational_history_review` e `herd_flow_review`, ambas derivadas de `MetricResult` existentes e apresentadas como `DecisionRecommendation` não persistidas. A auditoria conjunta confirmou perguntas distintas, ausência de duplicação relevante, fontes/cobertura/limitações explícitas, isolamento por fazenda e CTAs exclusivamente navegacionais. A consolidação foi apenas apresentacional; Evento, Agenda, `state_*`, writers, Dexie, sync e banco permaneceram inalterados.

O [gate de fontes da Fase 22](../review/F22_SOURCE_GATE.md) classificou `22A_PARTIAL` e `22B_PARTIAL`; a integração posterior do PR `#108` satisfez `B4 REMOTE_CONVERGENCE_VERIFIED` e desbloqueou tecnicamente o source gate de 22C, sem iniciar sua implementação. A F22A.1 adiciona `selectLatestObservedWeight`, a F22A.2 seleciona o intervalo factual e a F22A.3 calcula somente `weightDeltaKg` e `gmdKgPerDay` a partir desse contrato. A [política técnica F22A.2B](../review/F22A_GMD_INTERVAL_POLICY.md) permanece contextual: todo resultado calculado expõe `reliability = UNCLASSIFIED` e `operationalUse = NOT_AUTHORIZED`. O [gate de adoção F22A.4](../review/F22A_GMD_ADOPTION_GATE.md) confirmou que nenhum consumidor atual é `MIGRATABLE_NOW`: telas individuais exigem UX qualificadora, KPI executivo está bloqueado por confiabilidade e occupancy deve permanecer separado. Nenhuma UI, migration, RLS, RPC, Dexie, sync ou writer foi alterado.

Atualização posterior: o [contrato F22C](../review/F22C_HISTORICAL_OCCUPANCY_SOURCE_GATE.md) confirmou fontes históricas `READY` para animal→lote e lote→pasto. F22C.1 implementa intervalos factuais de lote, F22C.2 compõe animal→pasto, F22C.3 qualifica duração e agrega, e o fechamento integra pesagens factuais à ocupação qualificada. Delta e GMD representam somente a janela observada, mantêm reliability não classificada e uso operacional não autorizado; ausência ou conflito permanecem `null`. Builders, cards e cockpits compatíveis deixaram de usar o cálculo legado como fonte. UA e lotação permanecem separados.

A [F22B.1 Economic Coverage](../review/F22B_ECONOMIC_COVERAGE.md) adiciona `selectEconomicCoverage`, read model puro por fazenda e período. O contrato separa receitas e custos factuais, ausência e zero observado, categorias desconhecidas, estornos e operações comerciais sem financeiro associado; exige coverage de fonte explícita e não calcula saldo, resultado, lucro, margem, ROI ou custo unitário. Nenhum consumer, banco ou fluxo offline foi alterado.

A Fase 13 está funcionalmente encerrada. A Reprodução Operacional v1 cobre cobertura/IA, diagnóstico, PRENHA/VAZIA e DPP reconstruíveis, parto, aborto/perda, cria, correção append-only e seis Agendas neonatais na Agenda Sanitária v2.

A Fase 14 — Compra/Venda Operacional permanece encerrada. As operações comerciais individual e em lote foram integradas; o contrato kg/@ foi preservado; precificação e simulação comercial foram incorporadas; a simulação permanece não factual; e a Importação V2 foi integrada com preview, versionamento, chunks, idempotência e offline-first.

A Fase 15 — KPIs/Relatórios está tecnicamente concluída e integrada em `main@0d425d1e8786d7cd50ea3d96594f836da99a2ecb`. O contrato inclui `MetricResult<T>` com `complete`/`partial`/`unavailable`, cobertura histórica conservadora, período e timezone da fazenda com fallback runtime declarado, isolamento por `fazendaId`, reprodução canônica, comercial factual v2, histórico factual de entradas/saídas/categorias do rebanho, Agenda Sanitária v2 preferencial e exportações com cobertura/escopo/período/timezone. Nenhuma nova fonte de verdade foi criada.

A validação da Fase 15 confirmou 16 testes focados, `quality:gate`, build, typecheck compatível, Prettier nos arquivos afetados, `git diff --check` e Validate repository remoto. A integração ocorreu sem migration, RLS, schema, RPC, Edge Function, grant ou sync remoto; produção não foi alterada.

A Fase 16 — Financeiro Gerencial — foi integralmente concluída e integrada via PR #94. A implementação incluiu hardening offline de `finance_transactions` e `finance_categories`, hardening semântico de valores e status do ledger, classificação canônica cruzada (Evento × ledger × comercial) para prevenir dupla contagem, e separação clara entre caixa, competência, previsão e vencidos. Os KPIs ganharam cobertura conservadora (ausência de dados não é zero factual). As categorias default passaram a usar UUID determinístico customizado baseado em SHA-256 com identidade convergente cliente/Postgres e resolução de colisão estrita. A Fase 16 também introduziu o estorno append-only (com a coluna `reverses_transaction_id`) e atualizou a Edge Function `sync-batch` e o Dexie para a v29. O RLS permaneceu preservado. A validação de upgrade legado isolado, 43 testes focados, gates de qualidade e build de produção passaram com sucesso.

**Importante:** A migration `20260601000000_financeiro_estorno_categorias.sql` está presente no staging. A F24.0 inventariou 49 migrations canônicas presentes no staging e duas versões remotas adicionais de reparo; produção permanece `NOT_TESTED` e promoção não autorizada.

## Hardening transversal integrado — PR #96

O ciclo de auditoria operacional foi integrado em `main` via PR #96. O pacote consolidou isolamento local por fazenda nas telas de detalhe, occupancy pelo read model canônico, cadastro e leitura societária pelo contrato vigente, reconciliação mista por operação, retry idempotente, sucesso parcial sanitário, locks locais de submit, acessibilidade dos dialogs e consistência dos gates de importação/lint.

No sync, o pacote preservou o contrato canônico de resultado por operação, rollback e retry descrito no [mapa operacional](../architecture/OPERATIONAL_FLOWS.md); este documento registra apenas o estado integrado.

O merge também versionou a configuração local descartável do Supabase, o ajuste de `search_path` de `pgcrypto` e alterações do `sync-batch` já contidas na branch acumulada. O baseline funcional foi executado apenas contra Supabase local descartável; esta integração não executou deploy de migration, RLS, RPC ou Edge Function em staging/produção.

Validação final: 2.668 testes em 354 arquivos, lint, build, gates documentais, cleanup Supabase e `Repository must remain clean` passaram no CI de `main` ([run 32619923698](https://github.com/maresdeandrade/RebanhoSync/actions/runs/32619923698)). O teste focado de reprodução/sync passou com 5/5 casos após o merge.

## Estado reprodutivo consolidado

- cobertura/IA, diagnóstico, parto e aborto são Eventos factuais;
- PRENHA, VAZIA, DPP, último parto e perda vigente vêm da projeção histórica;
- parto cria vínculo determinístico mãe–parto–cria e seis Agendas sanitárias v2;
- Agenda neonatal representa intenção futura e não prova execução;
- aborto não cria cria ou Agenda e remove a DPP do episódio encerrado;
- correção é novo Evento append-only;
- `taxonomy_facts` é cache derivado e não é fonte concorrente nas telas com contexto factual;
- retry/replay, rollback, atomicidade e isolamento por `fazenda_id` permanecem preservados.

## Estado sanitário consolidado

**V3.1/V3.2 integrada — PR [#265](https://github.com/maresdeandrade/RebanhoSync/pull/265), merge `23893a97` em 01/11/2026.** Fundação, execução progressiva e recovery offline integrados; [evidências e limites](../review/CURRENT_PHASE_HANDOFF.md#entregas-integradas-até-os-prs-264-e-265--01112026). A homologação local não comprova implantação/ativação real, PWA totalmente desconectada, colaboração completa, fechamento gerencial ou continuidade naquele recorte; esses contratos foram posteriormente integrados por #268. **BLQ-002/003 ABERTOS; GATE-03 BLOQUEADO.** As notas de autorização de 30/10 abaixo são snapshots históricos anteriores à integração.

**Snapshot histórico de governança — 30/10/2026, anterior à execução e integração V3.1/V3.2:** [DESIGN V3 APROVADO PELO PRODUCT OWNER](../superpowers/specs/2026-10-30-sanitario-agenda-v3-design.md#autoridade-e-proveniência), formalizado no checkout `762226630fb54abbf9303d6e292be85fb28c9df2`. Múltiplos Eventos progressivos, colaboração, fechamento limitado ao estado conhecido e continuidade são decisões de design; não são capacidades V3 implementadas/certificadas. A política de fechamento offline está resolvida; [pendências técnicas](../review/OPEN_REVIEW_ITEMS.md#agenda-sanitária-v3--pendências-técnicas-do-design-aprovado) e [incrementos candidatos](../review/MASTER_BACKLOG_EXECUTION_PLAN.md#incrementos-candidatos-da-agenda-sanitária-v3) permanecem sem autorização de início. Participação operacional difere de visualização; participação irrecuperável exige procedimento excepcional futuro, sem fechamento forçado automático. **BLQ-002/003 abertos; UX-DISCOVERY-02 GATE-03 BLOQUEADO; implementação V3 não autorizada.** Esta atualização é documental: não muda as baselines de certificação, o estado técnico F24 ou rollout dos snapshots abaixo.

- Agenda Sanitária v2 representa intenção/tarefa futura.
- Evento sanitário representa fato histórico executado.
- Closure administrativa encerra a intenção e não comprova execução.
- Conformidade Sanitária v2 é read model local derivado, somente leitura.
- Conformidade é recalculada a partir de fatos e não libera venda, abate, leite ou aptidão operacional.
- Execução parcial vale somente para animais vinculados ao Evento.
- `external_declared` não comprova regra crítica.
- `external_documented` exige referência de evidência para comprovação crítica.
- Baixa de estoque depende de Evento factual.
- Carência depende de produto executado e fonte técnica explícita.
- Correção sanitária é novo Evento factual vinculado; cadeia ramificada é conflito explícito.
- Carência vigente é projeção reconstruível da cadeia factual e dos snapshots congelados.
- Estados calculado, ausência explícita, desconhecido, ambíguo e não permitido permanecem distintos.
- Carne e leite são finalidades independentes; carência encerrada não autoriza operação comercial.
- Tags, sinais, insights e status de sync não são fontes críticas.

## Sync Sanitário v2

Implementado:

- migration expand;
- `revision` e `expected_revision`;
- `client_op_id`, `client_tx_id` e `domain_op_id`;
- vínculo Evento → Agenda Sanitária v2;
- relação append-only Evento–Animal;
- ledger de idempotência;
- gate autoritativo fail-closed;
- comandos `create_agenda`, `replace_agenda_animals`, `apply_factual_core` e `close_agenda`;
- `sync-batch` v20 e typecheck Deno limpo;
- worker/reconcile com `APPLIED`, `RETRYABLE`, `REJECTED`, `CONFLICT` e `BLOCKED_DEPENDENCY`;
- Dexie v28 e store factual `event_eventos_animais`;
- manifesto de cutover `PREPARED`, `APPLYING`, `APPLIED` e `FAILED`;
- fila compartilhada, pull/reconcile não destrutivo e feature flag local fail-closed.

Estado dos subitens:

| Subitem | Estado |
|---|---|
| 3.1–3.3 Schema, migrations e RLS | Concluídos |
| 3.4–3.11 e 3.13 Sync funcional | Concluído e certificado no escopo da Fase 12 |
| 3.12 Conflito multi-dispositivo | Desenvolvimento concluído; blocker stale da plataforma superado em 05/10/2026, sem certificação universal |
| 4 Produto técnico e fonte por campo | Concluído |
| 5 Correção sanitária append-only | Concluído |
| 6 Carência sanitária operacional | Concluído |
| Hardening integrado local | Concluído |

## Ambiente e rollout

- Supabase staging: `zqloazqzhwauamcejmuz` (49 migrations canônicas presentes; duas versões remotas adicionais de reparo, `20260901192728` e `20260901192731`).
- Auth / Grants: privilégios de tabelas autenticadas reconciliados (`20260826230107`), validado localmente, aplicado em staging; produção pendente.
- Admin Track: A1.1 + A2 + A2.1 + A4 operacionais em staging; provisionamento e smoke de SuperAdmin validados; produção pendente.
- F16 Financeiro: migration aplicada em staging; produção pendente.
- B4 Movimentação: `eventos_movimentacao` integrado em `STANDARD_EVENT_DETAIL_REMOTE_TABLES`; convergência automatizada e round-trip remoto A → staging → B, incluindo clean install, comprovados (`REMOTE_CONVERGENCE_VERIFIED`); gate técnico da F22C desbloqueado, sem iniciar a F22C.
- Trilha C (Hardening Banco / Advisor / Performance): C0 (Inventário Autoritativo), C1 (Hardening SECURITY DEFINER & EXECUTE), C2 (Search Path & Auth Hardening), C3 (auth_rls_initplan: 8 → 0), C4 (Permissive Policies: 17 operacionais resolvidos, 6 residuais aceitos), C5 (Foreign Keys / Indexes: CLOSED_EVIDENCE_ONLY [148 FKs mapeadas; 92 unindexed advisor info classificados como NO_ACTION após análise de carga]), C6 (Workload Evidence: CLOSED [1.939 queries de pg_stat_statements analisadas em janela de 43 dias sem spills ou gargalos em 17/17 domínios]) e C7 (Unused Indexes: CLOSED [306 índices distintos mapeados; 94 unused advisor info preservados para sync, soft-delete, constraints e FKs; zero drops arriscados]) concluídos. TECHNICAL_CONVERGENCE = CLOSED. Advisor findings informativos (92 unindexed FKs, 94 unused indexes) catalogados como KNOWN_NON_ACTIONABLE; 0 migrations necessárias; 148/148 policies idênticas em LOCAL e STAGING (100% paridade).
- Produção: não alterada (100% preservada).

- B3 Sync Sanitário v2:
  - `B3_IMPLEMENTATION = CLOSED`
  - `B3_REMOTE_MULTI_DEVICE_GATE = PARTIAL` (stale remoto certificado; multi-device completo não recertificado)
  - `B3_FEATURE_FLAG = false` (fail-closed)
  - `B3_BLOCKS_CURRENT_MAIN = NO`
  - `B3_BLOCKS_RELEASE = YES`
- Gate sanitário remoto: desligado (`fail-closed`).
- Feature flag local Sanitário v2: `false`.
- Rollout para usuários: não autorizado.
- Fixtures sintéticas residuais: zero.

## Recertificação remota stale Sanitário v2 — 05/10/2026

FATO CONFIRMADO: PR #176 integrada em `main@04e9be10c32c72afc240b080769d25f6b734feef`. A migration remota `20261004210000_sanitario_sync_v2_revision_conflict_pt409.sql` está aplicada; as três RPCs autoritativas usam `PT409` para stale revision. Ambiente `zqloazqzhwauamcejmuz`: `REMOTE_DEVELOPMENT_INTEGRATION / DISPOSABLE_INTEGRATION`; PostgreSQL `17.11.0.002`, PostgREST `14.18` e `sync-batch` ACTIVE v27.

```ini
SANITARIO_V2_E2E_PLATFORM_BLOCKED = CLOSED
B3_FEATURE_FLAG = false
B3_REMOTE_GATE = OFF
B3_ROLLOUT = NOT_AUTHORIZED
IMPORT_REAL_AUTHORIZED = false
```

A recertificação cobriu especificamente `replace_agenda_animals`: fixture isolada com usuário, fazenda, membership, dois animais e gate restrito; Agenda criada em revisão 0, mutação válida 0 → 1 e stale com `expected_revision=0`. Cada transporte usou novos `client_op_id`/`domain_op_id`, sem replay mascarando o conflito.

| Caminho | Latência | Resposta observada | Retry observado |
| --- | --- | --- | --- |
| PostgreSQL direto | 8,496 ms | `PT409 / SANITARIO_AGENDA_REVISION_CONFLICT current_revision=1` | exceção imediata capturada |
| PostgREST HTTP | 463 ms | HTTP 409, `PT409`, mensagem canônica e `current_revision=1` | uma tentativa |
| supabase-js 2.95.0 | 71 ms | `PT409`, mensagem canônica; sem `TimeoutError` | `fetch_count=1` |
| Edge v27 | 1978 ms | HTTP 200; `CONFLICT`, `SANITARIO_AGENDA_REVISION_CONFLICT`, `current_revision=1`, `retryable=false` | uma RPC stale |

Logs da janela de 05/10/2026, 13:47:15–13:47:29 UTC (10:47:15–10:47:29 em São Paulo): três conflitos `PT409` remotos em três virtual transactions; uma tentativa por RPC, sem amplificação massiva ou retry storm. A exceção SQL direta foi capturada e não integra esse contador. HTTP/Edge foram correlacionados por request IDs; transações PostgreSQL por função e janela temporal. A diferença aproximada de cinco segundos entre relógios cliente/servidor foi considerada.

Invariantes consultadas após os probes: Agenda permaneceu `revision=1`, `programada`; target permaneceu A2, `planejado`, conforme a mutação válida. Nenhum stale criou Evento, closure, alteração de target ou ledger adicional. Ledger continha somente criação e substituição válidas. Cleanup comprovou zero gates, agendas, targets, closures, fazendas, animais, memberships, usuários, ledger e queries ativas sintéticos; sessão encerrada e nenhum Evento append-only apagado.

Histórico preservado: antes da correção, PostgreSQL produzia `40001`; PostgREST 14.5 reexecutava massivamente, o request não respondia e supabase-js/Edge terminavam em timeout ou `RETRYABLE / SANITARIO_RPC_TIMEOUT`. A evidência de 05/10/2026 fecha esse blocker no cenário certificado.

Limites: as outras RPCs autoritativas não foram exercitadas nessa recertificação E2E; não houve regressão completa do Sanitário v2. Warning de collation `153.120 → 153.121` foi observado, não impediu os probes e não foi corrigido. O fechamento não autoriza rollout, publicação de catálogo, importação real ou alteração de produção, nem encerra F24 inteira.

## Próximo desenvolvimento

**Estado vigente — 18/11/2026:** #302 integrada; #301 validada e aberta, aguardando decisão de integração. F24.6 continua ativa e F24.6A1 encerrada no envelope certificado; F24.6A2 permanece proposta sem início, não pré-requisito automático para correções. Exceções curatoriais e verificações futuras devem seguir o alvo escolhido, sem reabrir entregas locais por ausência de deploy ou clientes legados inexistentes.

O próximo parágrafo é `HISTORICAL_CORRECT / SUPERSEDED` e preserva um snapshot da F24.4E/F24.5, não o estado corrente.

A Fase 22 e a Fase 23 permanecem formalmente encerradas. A F24.0 estabeleceu a baseline de release sem reabrir fases concluídas; a F24.1 fechou a inspeção com `MIGRATION_PRODUCTION_DELTA = BLOCKED`; F24.2, F24.3, F24.4A, F24.4B, F24.4C e F24.4D estão `CLOSED`. A F24.4D encerrou a caracterização cross-device e autoridade de relógio na branch `feat/f24-4d-cross-device-clock-authority`; a F24.4 permanece `IN_PROGRESS` e **F24.4E — Conflict Resolution Contract** permanece em andamento; E1 está integrada e E2 Animal→Lote está fechada e integrada pelo PR #175, com G3 resolvido somente nessa vertical. O blocker stale Sanitário v2 foi fechado em 05/10/2026; certificação remota completa e autorização de rollout continuam pendentes, e produção permanece `NOT_AUTHORIZED`.

## Fontes de detalhe

- [Plano ativo](../review/ACTIVE_PHASE_PLAN.md)
- [Handoff técnico atual](../review/CURRENT_PHASE_HANDOFF.md)
- [Roadmap](../product/ROADMAP.md)
- [Sanitário](../domain/SANITARIO.md)
- [Offline Sync](../technical/OFFLINE_SYNC.md)
- [ADR-0007](../technical/adrs/ADR-0007-sync-remoto-sanitario-v2-integrado.md)
