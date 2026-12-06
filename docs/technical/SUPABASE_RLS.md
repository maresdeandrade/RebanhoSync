# Supabase RLS — RebanhoSync

Atualizado em: 2026-12-01

## Objetivo

Definir o contrato técnico para Supabase, RLS, isolamento multi-tenant, RPCs, policies e migrations.

---

## Princípios

- `fazenda_id` é fronteira de isolamento.
- RLS é obrigatória para dados tenant-scoped.
- UI não é fronteira de autorização.
- Client não pode expor `service_role`.
- Relações sensíveis devem impedir vínculo cross-tenant.
- RPC privilegiada exige validação explícita.
- Migrations ativas são fonte técnica superior a docs.

---

## Fonte de verdade

1. Migrations ativas.
2. Código que consome o contrato.
3. `docs/context/PROJECT_STATUS.md`.
4. Docs normativos ativos.
5. Docs derivados.
6. Histórico/archive.

## Snapshot do Sync Sanitário v2 — 19 a 21/10/2026

Os registros R01–R04B.2 abaixo preservam o estado observado nas datas indicadas.
Referências históricas a migrations não aplicadas não descrevem o inventário atual:
em 21/11/2026, as 83 versões anteriores constam no remoto, enquanto J04/Bloco 1
continuam somente locais. [Estado vigente](../context/PROJECT_STATUS.md#estado-atual)
e [inventário somente leitura](../review/evidence/BLOCK1_INTEGRATION_20261121.json).

- Backend anteriormente chamado staging: `zqloazqzhwauamcejmuz`,
  confirmado como consumidor do frontend de produção; não é homologação isolada.
- Nenhum projeto exclusivo de homologação foi comprovado entre os projetos acessíveis.
- Frontend publicado: sem novo deploy nesta execução.
- Gate sanitário remoto: desligado e fail-closed.
- Feature flag local: `false`; não é fronteira de autorização.
- Rollout para usuários: não autorizado.
- R01 aplicada ao backend existente de testes em 19/10/2026: 63 migrations, curadoria/plano/reagendamento
  instalados, catálogo vazio e gates OFF. Recuperação lógica, compatibilidade e
  efeito auxiliar de login da CLI: [evidência R01](../review/evidence/SANITARIO_V2_R01_APLICADA_20261019.md).
- R02 publicada em 19/10/2026: `sync-batch` v27 → v28, `verify_jwt=true`, 14 arquivos
  conferidos após download e secrets preservados por digest. Gates OFF e catálogo vazio.
  Smoke remoto autenticado não certificado por ausência de sessão acessível:
  [evidência R02](../review/evidence/SANITARIO_V2_R02_EXECUCAO_20261019.md).
  R03 executada em 19/10/2026: 144 registros de catálogo, incluindo 20 itens draft,
  sem aprovação ou automação; dry-run posterior com 144 skips e quatro rejeições esperadas.
  [Evidência R03](../review/evidence/SANITARIO_V2_R03_EXECUCAO_20261019.md).
  R04: concessão administrativa explicitamente autorizada e auditada em 20/10/2026,
  exclusivamente à conta principal identificada; cinco decisões posteriores autorizaram sete itens.
  [Evidência da concessão R04](../review/evidence/SANITARIO_V2_R04_CONCESSAO_20261020.md).
  R05 concluída no escopo desktop A/B expressamente autorizado: sete Agendas e zero Eventos,
  gates novamente OFF. [Evidência R05](../review/evidence/SANITARIO_V2_R05_EXECUCAO_20261020.md).

R04B local: `20261020232807_sanitario_class_scheme_planning_v2.sql` estende as três funções
curatoriais existentes para variantes por classe. O digest inclui a classe global revisada e a
decisão trava essa linha junto às fontes/coberturas, preservando autenticação, CAS, replay e auditoria.
Não altera dados nem ACLs, não ativa gates e não aprova itens. Migration não aplicada remotamente;
as cinco candidatas ainda precisam publicação canônica, preview autenticado e autorização específica.
Ver [contrato e integridade R04B](../review/SANITARIO_V2_R04B_CLASSES_20261021.md).

R04B.2 local: o caminho público `--incremental` do mesmo importador aplica o delta sob locks,
CAS e transação, preserva os sete aprovados/Agendas e exige gates OFF. A decisão normaliza
`proposal_only=false` junto às flags de aprovação. Lote SQL preparado mantém versão/nome/bytes
da única migration e histórico 63→64; não houve execução remota. Ver [certificação R04B.2](../review/SANITARIO_V2_R04B2_CERTIFICACAO_20261021.md).

A fundação de RLS e isolamento multi-tenant/fazenda do Sync Sanitário v2 está tecnicamente concluída. Isso não conclui o sync nem autoriza rollout.

O `sync-batch` autentica e valida membership antes da execução server-side. As funções internas revalidam tenant, `fazenda_id`, revisão, estado e idempotência. `service_role` não é exposto no cliente.

`SANITARIO_V2_E2E_PLATFORM_BLOCKED = CLOSED` em 05/10/2026 após PT409, PostgREST 14.18 e E2E remoto stale de `replace_agenda_animals`. Historicamente, `40001` não retornava pelo transporte antes do timeout. Ver [evidência canônica](../context/PROJECT_STATUS.md#recertificação-remota-stale-sanitário-v2--05102026). Gate remoto `OFF`, flag `false`, rollout e importação real não autorizados; outras RPCs não foram recertificadas.

---

## Regras de RLS

### Flags da fazenda e perfil — Bloco 1 local, 20/11/2026

A migration `20261121023104_block1_farm_security_flags_guard.sql`, posterior à J04,
acrescenta uma guarda `BEFORE UPDATE OF metadata` em `fazendas`. Mudança efetiva de
`eventos_rollout.strict_rules_enabled` ou `strict_anti_teleporte` exige owner ativo da
própria fazenda. Ausência/valor não booleano mantém o default efetivo `true`, conforme
o resolver existente. RLS e permissões legítimas de manager para os demais dados
permanecem. A guarda usa o lock da linha também adotado pela administração J04;
payload antigo de manager e autoridade revogada enquanto a escrita espera foram testados.

Os escritores de metadata em Editar Fazenda e Configurações condicionam o salvamento
ao ID e `updated_at` carregados, exigem uma linha retornada e rejeitam conflito com
orientação de recarga. Isso impede que preferências antigas de um owner restaurem flags.
Essa proteção do cliente complementa a guarda no servidor; não concede autoridade.

Perfil usa upsert em `user_profiles.user_id` com retorno confirmado. A PK, FK para
Auth e RLS self de INSERT/UPDATE já existentes permitem criar a linha ausente e
rejeitam escrita por outra identidade. Email e identidade canônica continuam no Auth;
perfil e metadata editável não comprovam autorização. Não houve mudança no storage.

As migrations de autorização J04, a correção de leitura direta e a guarda foram
validadas em instalação local isolada. Não houve aplicação remota; integração e
disponibilização continuam pendentes.

### Convites e administração de membros

As migrations `20261128000000_j04_invite_member_role_authorization_fix.sql` e
`20261129050100_farm_invites_select_role_rls_fix.sql` estabelecem a matriz de
autorização vigente para membros e convites:

- Owner pode administrar papéis, membros e convites da própria fazenda. Rebaixar ou
  remover o último proprietário ativo é rejeitado, inclusive sob concorrência.
- Manager pode criar e cancelar convites e revogar vínculos somente de cowboy; não
  pode administrar owner/manager nem conceder outro papel.
- Cowboy pode consultar a equipe, mas não administrar papéis, vínculos ou convites.
- Todo integrante ativo pode consultar contatos de colegas da mesma fazenda. As
  policies de `user_profiles` e a RPC `get_user_emails` limitam a consulta à própria
  identidade ou a membros ativos de uma fazenda em comum; `get_user_emails` também
  preserva a exceção explícita de `is_app_admin()` e só pode ser executada por
  `authenticated`. O acesso de um membro comum é perdido após revogação do vínculo.

O `SELECT` direto em `farm_invites` segue a mesma fronteira de fazenda: owner lê todos
os convites da própria fazenda; manager lê somente os de cowboy; cowboy e usuários
externos não leem linhas nem tokens. A política não libera leitura em outra fazenda.
`get_invite_preview` continua sendo uma RPC separada para prévia, sem exigir leitura
direta da tabela. A escrita direta em `user_fazendas` continua indisponível aos clientes.

`accept_invite` vincula o aceite à identidade confirmada no Supabase Auth: email do
convite exige email confirmado correspondente; convite somente por telefone exige
telefone confirmado correspondente. Perfil e `user_metadata` editáveis não comprovam
identidade. Após serializar a decisão pelo lock da fazenda, a RPC revalida se o emissor
continua ativo e autorizado para aquele papel. As assinaturas de `accept_invite` e
`get_invite_preview` permanecem inalteradas; replay de aceite só é no-op para vínculo
ativo, e convite antigo não restaura vínculo revogado.

`admin_remove_member` encerra o vínculo da fazenda por `deleted_at`; não exclui a
conta em `auth.users` nem outros vínculos com fazendas. RPCs de criação/cancelamento
de convite e administração de membros serializam decisões pela linha da fazenda.

### Contas comerciais

A migration `20261201150000_commercial_accounts_foundation.sql` mantém identidade Auth,
membership operacional e responsabilidade financeira como conceitos distintos.
`commercial_accounts.financial_responsible_user_id` identifica quem responde pela conta;
`commercial_account_farm_links` registra solicitações e vínculos históricos com fazendas.
Ser owner ou membro de uma fazenda não cria vínculo comercial automaticamente.

As duas tabelas têm RLS habilitada. `authenticated` possui somente `SELECT` direto,
filtrado ao responsável financeiro na conta e ao responsável ou owner ativo da fazenda
nos vínculos; escritas diretas são revogadas e as alterações passam por RPCs com
`SECURITY DEFINER`, `search_path` controlado e validação server-side. A aprovação do
vínculo exige owner ativo, e um índice parcial em `fazenda_id` impede mais de um vínculo
`active` por fazenda. A transferência mantém o destinatário pendente separado e troca o
responsável financeiro somente após aceite autenticado desse destinatário.

`get_commercial_account_active_animal_count` é acessível ao responsável financeiro e
deriva a contagem sem persistir cópia: IDs distintos de animais `ativo`, não excluídos,
em fazendas não excluídas com vínculo comercial `active`.
COM-02, pela migration `20261204003500_commercial_account_capacity_com02.sql`, adiciona `contracted_animal_capacity` nullable
(`NULL` significa não configurada; zero é válido) e `capacity_version`, incrementada somente
quando a capacidade muda efetivamente. `get_commercial_account_capacity_snapshot` é
restrita ao responsável financeiro e deriva consumo, saldo, excedente e os status
`NOT_CONFIGURED`, `WITHIN_LIMIT`, `AT_LIMIT` e `OVER_LIMIT` da contagem canônica.
`OVER_LIMIT` é informativo: não bloqueia nem reescreve fatos pecuários.

`admin_set_commercial_account_capacity` exige sessão autenticada e `is_app_admin()`,
rejeita alteração da própria conta financeira e compara a versão esperada sob lock da
conta. O UUID da operação sustenta replay idempotente; alterações efetivas e no-ops
geram ações distintas no registro append-only `app_admin_audit_events`. Escritas diretas
nas tabelas comerciais permanecem revogadas.

Cada tabela tenant-scoped deve avaliar:

- RLS habilitada;
- policy de select;
- policy de insert;
- policy de update;
- policy de delete, se aplicável;
- vínculo com usuário/fazenda;
- papel do usuário;
- comportamento para outsider.

---

## `fazenda_id`

Quando aplicável:

- tabela deve conter `fazenda_id`;
- FKs devem preservar `fazenda_id`;
- relação entre entidades não deve cruzar fazendas;
- payload client não pode forçar acesso a outra fazenda.

---

## FKs compostas

Preferir FK composta com `fazenda_id` quando a relação envolver entidades tenant-scoped.

Exemplo conceitual:

```txt
(fazenda_id, animal_id) → animais(fazenda_id, id)

```

---

## RPCs

RPCs devem validar:

* usuário autenticado;
* membership;
* papel/permissão;
* fazenda_id;
* ownership operacional;
* payload;
* search_path.

> ⚠️ RPC com privilégio elevado deve ter justificativa explícita.

---

## Functions/triggers

Functions/triggers devem:

* evitar bypass involuntário de RLS;
* manter search_path controlado;
* preservar auditabilidade;
* não executar regra crítica sem fonte explícita;
* não criar efeitos colaterais invisíveis.

---

## Proibido

* expor service_role no client;
* abrir policy ampla com true sem justificativa;
* permitir cross-tenant por FK incompleta;
* confiar apenas em filtro de UI;
* dar escrita direta indevida em tabela de membership;
* criar RPC que aceita fazenda_id sem validar vínculo;
* alterar migration ativa sem tarefa explícita.

---

### Curadoria global sanitária V2

`20261017080447_sanitario_catalog_review_v2.sql` acrescenta `sanitario_catalog_review_preview_v2` e `sanitario_catalog_decide_v2`. Somente `authenticated` pode chamá-las; ambas exigem `auth.uid()` e `is_app_admin()`. A decisão bloqueia a associação em `app_superadmins` durante a transação. Os helpers internos não são executáveis pelas roles de API. Os grants/RLS de escrita direta no catálogo global permanecem restritos.

O servidor define ator, timestamp e referência auditável; o cliente não fornece identidade ou assinatura. Hash SHA-256 inclui protocolo, itens, fontes, coberturas e produtos registrados. A RPC recusa versões divergentes/obsoletas, fontes insuficientes e restrições permanentes. Locks de protocolo, itens e evidências impedem publicação sobre conteúdo concorrente; o ID da intenção serializa retries. O mesmo pedido/ator retorna o recibo imutável existente, e reutilização divergente é conflito.

A promoção e a inserção em `app_admin_audit_events` pertencem à mesma transação: falha na auditoria reverte estados e permissões. Nenhuma nova tabela é fonte de aprovação. A mudança é aditiva e preserva IDs históricos. Intenção pendente no browser não escreve catálogo offline; retomada exige nova chamada autenticada. Clientes anteriores não reconhecem a decisão regional por campo e mantêm a automação correspondente bloqueada. Gates de sync não são habilitados por esta migration. Evidências: [aprovação e homologação](../review/evidence/SANITARIO_V2_APROVACAO_ELETRONICA_20261017.md).

### Plano e Agenda sanitários V2

`20261017195545_sanitario_planning_convergence_v2.sql` acrescenta as RPCs privadas
`internal_sanitario_sync_v2_set_automation_plan` e
`internal_sanitario_sync_v2_reschedule_agenda`. Somente service-role pode executá-las;
o Edge autentica a sessão, e a autorização interna revalida owner/manager, farm,
contrato e gate. Não há grant novo para escrita direta pela role authenticated.

O plano usa CAS de revisão/conteúdo e o ledger sanitário existente. Um trigger recusa
alterar seu campo JSON pelo writer genérico ou por perfil obsoleto. Criação automática
de Agenda revalida a versão publicada e selecionada no plano, além de deduplicar
intenções entre dispositivos. Cancelamento continua no fechamento canônico existente.
RLS e FKs de fazenda permanecem; planejamento não concede aprovação global nem gera
fatos. A migration não ativa gates nem importa catálogo.
Validado somente em ambientes locais descartáveis:
[evidências e procedimento](../review/evidence/SANITARIO_V2_HOMOLOGACAO_20261019.md).

## Validação Supabase

Quando tocar RLS, RPC, migration, sync-batch ou baseline:

```bash
rtk node scripts/codex/validate-supabase-baseline-functional.mjs

```

Também validar, conforme escopo:

```bash
rtk pnpm run lint
rtk pnpm test
rtk pnpm run build

```

---

## Checklist

* [ ] RLS preservada.
* [ ] fazenda_id preservado.
* [ ] Sem cross-tenant.
* [ ] RPC valida usuário, papel e fazenda.
* [ ] search_path controlado quando aplicável.
* [ ] Nenhum service_role no client.
* [ ] Baseline Supabase validada se houve alteração relevante.

```
