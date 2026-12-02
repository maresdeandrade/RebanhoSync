# Offline e sync — RebanhoSync

Atualizado em: 2026-11-21

## Limite dos salvamentos administrativos — Bloco 1 local

O caminho de fila compartilhada abaixo descreve operações operacionais que efetivamente o utilizam. Perfil, preferências pessoais e os três escritores de `fazendas.metadata` afetados pelo Bloco 1 usam gravação remota direta autenticada. Não houve nova fila, adaptação do worker ou promessa de envio posterior desses formulários.

Erro de rede conserva o rascunho do Perfil enquanto a tela permanece montada; não prova persistência offline nem recuperação após navegação/recarga. Salvamento de metadata exige fazenda e `updated_at` carregados, confirma uma linha retornada e orienta recarga em conflito. A guarda SQL rejeita alteração efetiva das flags por não-owner inclusive em clientes antigos; o frontend atualizado também impede owner de restaurar uma versão antiga inadvertidamente.

`Em dia` é indicador auxiliar e não substitui ACK de uma operação específica nem comprovação de confirmação remota. Perfil/configuração salva não é Evento executado. [Arquitetura](./ARCHITECTURE.md#fluxos-administrativos-diretos--j04bloco-1-local), [suporte operacional](../manuals/support/FAQ_SYNC.md) e [limites de disponibilização](../context/PROJECT_STATUS.md#estado-atual).

## Navegação de pastos com aplicativo carregado

Com o aplicativo carregado online, o detalhe de pasto é incluído no carregamento inicial, permitindo a navegação da edição para o detalhe durante a indisponibilidade de rede no cenário verificado. A edição persiste pela fila local e é reconciliada após reconexão. Isso não comprova que o aplicativo possa iniciar ou recarregar totalmente offline; cold start e cache dos demais recursos permanecem no escopo da J29.

## Responsabilidade documental

Este documento descreve os detalhes internos do mecanismo offline/sync. O [Mapa Oficial de Fluxos e Contratos](../architecture/OPERATIONAL_FLOWS.md) é o contrato canônico de como esse mecanismo participa dos fluxos de domínio; fontes de verdade de domínio não são redefinidas aqui.

Para impacto operacional, consulte no mapa os contratos de resultado por operação (`APPLIED`, `APPLIED_ALTERED`, `RETRYABLE`, `REJECTED` e `BLOCKED_DEPENDENCY`), proteção de pending, pull padrão ou especializado, retry e preservação de identidade.

## Evolução sanitária vigente

#268 integra colaboração/fechamento/continuidade; #293 aposentou a Edge `sanitario-reconcile` no repositório. O fluxo atual usa fila/worker, `sync-batch`, RPC e pull/reconciliação canônicos; a aposentadoria de uma Edge não elimina a reconciliação local.

#302 integra comandos de adoção/monitoramento e variante com CAS/replay, avaliações factuais append-only e unicidade individual de Agenda. O envio revalida sessão e fazenda; configuração pendente não substitui estado confirmado. Avaliação não gera efeito farmacológico.

#301 integrada, acrescenta vínculo estoque–produto V2 e validação do vínculo no `sync-batch`. Indicadores só leem fatos, participantes e movimentos; não criam fila, consumo ou fonte de verdade paralela. [estado e evidências](../review/CURRENT_PHASE_HANDOFF.md#consolidação-pós-302-e-validação-da-303--19112026).

## Contrato geral

O fluxo é local-first e usa uma única fila compartilhada:

```txt
ação local
→ queue_gestures
→ queue_ops
→ sync-batch
→ resultado por operação
→ worker/reconcile
→ pull/merge não destrutivo
```

Regras:

- retry/replay reutiliza identidades estáveis;
- sucesso parcial é explícito;
- fatos aceitos não sofrem rollback destrutivo;
- dependências bloqueadas não entram em loop agressivo;
- pull respeita `fazenda_id`, cursores e tombstones;
- `catalog_*` permanece pull-only quando definido pelo contrato;
- `state_*` não é superfície direta de push.

## Plano e Agendas sanitárias V2

> Descrição histórica do plano de automação e seu transporte. #285 retirou a geração automática do produto; não interpretar esta seção como fluxo atual de criação automática. Para monitoramento, planejamento manual e execução, prevalece a evolução sanitária vigente acima.

O plano continua em `fazenda_sanidade_config.payload.sanitary_agenda_automation_v2`.
O writer existente produz gesto/operação com before snapshot; o worker traduz somente
essa alteração de plano para `set_automation_plan`, preservando os UUIDs da fila.
Atualizações de perfil contendo outros campos mantêm seu transporte. O banco protege
o campo do plano contra escrita direta ou sobrescrita por perfil obsoleto.

A RPC interna usa o ledger sanitário existente, membership owner/manager e gate da
fazenda. O CAS compara revisão e conteúdo-base, excluindo apenas os três campos de
confirmação/relógio que o servidor autentica. Conflito exige revisão explícita; não
há rebase automático. O cliente aceita timestamps RFC3339 com offset retornados pelo
PostgreSQL. A publicação global e a ativação da fazenda continuam decisões distintas.

Agendas novas no ambiente isolado usam UUID estável derivado da intenção já calculada
pelo motor, o comando `create_agenda` e as stores/fila existentes. A RPC valida a
versão publicada e a seleção/revisão ativa do plano para geração automática. Criações
concorrentes da mesma identidade retornam o estado canônico, sem desfazer cancelamento,
reagendamento ou execução. Outra identidade para o mesmo dedup automático é conflito.

Cancelamento usa `close_agenda`; reagendamento usa `reschedule_agenda`, ambos com
revisão esperada e recibo idempotente. Uma mutação aguarda seu predecessor local
pendente, inclusive durante retry. Falta de dependência remota permanece bloqueada
para recuperação. Nenhum desses comandos cria Evento, detalhe factual, estoque ou carência.

O pull sanitário ordenado inclui o plano antes das Agendas. Merge/reconnect protege
linhas pendentes e não avança seus cursores prematuramente; filas canônicas antigas
sem farm no envelope usam o farm do gesto. Somente ACK instalado e reconciliação
confirmam convergência; uma linha no Dexie não comprova sincronização remota.

A antiga constante de staging referencia produção e está explicitamente negada para
novos enqueues. Homologação remota exige referência exclusiva registrada em
`config/backend-targets.json`, endpoints coerentes, chave pública com hash registrado,
gate de banco e cutover aplicado. Flags de cliente não substituem esses contratos.
IDs textuais históricos continuam locais, sem renumeração de referências ou migração
implícita. As operações UUID já enfileiradas preservam suas identidades.

Evidências locais e procedimento remoto condicionado a autorização:
[homologação sanitária V2](../review/evidence/SANITARIO_V2_HOMOLOGACAO_20261019.md).

## Concorrência de estado e autoridade de relógio — F24.4C / F24.4D

`UPDATE` de `animais` pelo caminho genérico usa controle otimista de concorrência. A
`revision` é a versão remota autoritativa (`STATE_WINNER_AUTHORITY = SERVER_REVISION_CAS`);
`expected_revision` é o snapshot persistido na operação antes da mutação otimista e
transportado no envelope HTTP de sync (`mapOperationForSync`). Retry/reload reutiliza
rigorosamente `client_op_id`, `client_tx_id` e `expected_revision`, sem recalcular a versão esperada.

Contratos certificados na F24.4D:
- **CAS server-authoritative:** O servidor valida `expected_revision` contra a `revision` persistida. Timestamps do cliente (`client_recorded_at`) não decidem o vencedor de estado. Divergência de revisão retorna `CONFLICT / STATE_REVISION_CONFLICT`, terminal e sem retry automático. Cliente legado sem `expected_revision` falha de modo fechado.
- **Replay de lost ACK:** Reenvio da mesma identidade após sucesso remoto não reaplica a mutação nem incrementa a revisão remota (idempotência remota).
- **Distinção entre ACK e convergência:** O ACK remoto apenas terminaliza o resultado da operação na fila local. A convergência da projeção local para o novo snapshot remoto ocorre via reconciliação/pull (`drainReconciliationObligations` + `pullDataForFarm`). Não há convergência automática presumida no mero recebimento do ACK de um conflito.
- **Isolamento de farm switch:** Operações pendentes de uma fazenda permanecem isoladas no IndexedDB e não contaminam nem são contaminadas por pulls/writes de outra fazenda.
- **Clock local no scheduling:** `next_attempt_at` e `created_at` afetam unicamente o agendamento local da fila e elegibilidade de retry (`isGestureReadyForSync`), sem alterar identidades, recalcular `expected_revision`, reabrir conflitos terminais ou causar estagnação permanente após retorno do relógio à normalidade.

O escopo é `ANIMAIS_ONLY`. Demais `state_*`, delete/tombstone completo, field-level merge e multi-device físico não foram generalizados nem certificados (`REAL_PHYSICAL_MULTI_DEVICE = NOT_PROVEN`).

### Refresh pós-ACK restrito — F24.6A1-E1

Uma única operação genérica `UPDATE animais`, com resultado individual exatamente
`APPLIED`, identidade/fazenda/metadados reconhecidos, `expected_revision` válido e
somente `observacoes` como campo de negócio, recebe refresh imediato por ID e
fazenda. Shapes legados/desconhecidos, operações adicionais, resultados mistos e
writers canônicos mantêm o refresh integral existente.

O mesmo pull busca todas as tabelas derivadas antes de instalar: `animais` dirigido
sempre usa merge; `agenda_itens` continua integral, replace da fazenda ativa ou
merge da inativa. Um plano filtrado com replace é rejeitado antes de consultar.
Cobertura bruta do alvo exige ID/fazenda/revision válidos, incluindo tombstone;
ausência/incompletude aborta a instalação conjunta. Pending continua protegido.

O ACK continua atômico com a obrigação durável e remoção das operações. Refresh
dirigido não conclui a obrigação integral nem avança cursor completo. Outro animal
alterado por outro cliente converge no drain integral existente; farm inativa
continua dependendo de atendimento/drain explícito. Receipt não instala snapshot
e revisões já capturadas não são recalculadas. Sem mudança de scheduler ou retry.

## Animal→Lote — F24.4E2

O [contrato operacional](../architecture/OPERATIONAL_FLOWS.md#9-movimentações) e a
[recertificação F24.4E2, seção 18](../review/F24_4E2_MOVEMENT_EVENT_STATE_CONVERGENCE.md#18-closure-remediation--recertification--b1m1m2m3)
registram o writer único `movement_v1/apply_animal_lot`, ativo na fila compartilhada.
Inserts factuais genéricos Animal→Lote são bloqueados na Edge e no banco. O seletor
original e o digest persistidos são imutáveis em retry/replay; não há dual-write.

`operation_identity` associa a resposta à farm/event/op/tx original, separadamente do
receipt técnico imutável. REJECTED e IDENTITY_DIVERGENCE não exigem receipt factual
completo para consumo seguro; resposta de outra operação não pode ser consumida.
Pending causal é retomado pelo servidor com decisão técnica append-only; sua resolução
não depende de reenviar o filho. O cliente observa o resultado efetivo pelo pull.

ACK remoto não equivale à reconciliação concluída: operações em `RECONCILE` preservam
animal, Evento, detail e intenção otimista até instalação local do resultado remoto. Replace de uma fazenda substitui
somente seus registros não protegidos, sem clear global. O pull captura identidades e
`generation_id` da obrigação antes das leituras e conclui somente as operações capturadas,
com geração ainda igual e resultados necessários observados, na transação de instalação.
ACK posterior permanece protegido para outro ciclo, inclusive após restart/farm-switch.

E2 Animal→Lote está CLOSED / INTEGRATED pelo PR #175 (`MERGED`), no baseline atual
`main@1456de00a8b19f555e99a3541394ec5cc97db797`. G3 dessa vertical está RESOLVED.
F24.4E está CLOSED no [closeout local de 05/10/2026](../review/F24_4E_CONFLICT_RESOLUTION_CONTRACT.md#14-closeout-local-da-f244e--05102026),
com F24.4F pronta após merge/rebaseline. O guard local discrimina detalhe pelo sujeito
do Evento pai (persistido ou no batch inteiro na Edge), sem inferir animal dos endpoints
de lote. Lote→Pasto real, inclusive remoção, passou na Edge e em INSERT direto; Animal→Lote
genérico continua bloqueado. Migration forward-only `20261005175412`, sem mudar RLS,
executor privado, builder, CAS ou `movement_v1`. Nenhuma aplicação remota nesta entrega.
Lote→Pasto, occupancy, correção de movimento e paginação global do pull não são certificados
por essa entrega; N1 reentrada de `createGesture` permanece DEFERRED.

## Lote→Pasto — contrato único J10

O comando `movement_lot_pasture_v1` materializa evento, detalhe, lote e ocupação
localmente e envia uma única operação com `event_id`, `client_tx_id` e `client_op_id`
estáveis. O servidor aplica fato e projeção transacionalmente ou conserva o fato
com conflito de projeção. O recibo remoto é persistido antes da reconciliação;
ACK não elimina a proteção local. A instalação verifica identidade, fazenda,
geração, pendências e estado local capturado antes de concluir a obrigação.

O pull corrente lê lotes e ocupações abertas no mesmo snapshot autenticado; o
histórico permanece em Eventos e detalhes, consultados separadamente. Leituras
concorrentes que alteram a projeção local abortam a instalação e mantêm o trabalho
para nova tentativa. Reconexão e atualização periódica da fazenda ativa criam
obrigação durável de atualização; o histórico paginado converge em nova leitura
após alterações concorrentes entre páginas.

O cutover exige janela coordenada e autorização própria para cada implantação:

1. Suspender movimentações Lote→Pasto nos clientes; inspecionar os perfis e as
   filas pertinentes, inclusive os não cobertos pela J10. Distinguir operações
   antigas não aplicadas, parcialmente confirmadas, concluídas e conflitantes;
   preservar fatos aceitos, projeções posteriores e rejeições. Pendências sem
   resolução comprovada impedem a transição; não há conversão ou limpeza automática.
2. Aplicar a migration forward-only no ambiente autorizado e verificar RPC, RLS e
   snapshot. Clientes antigos não são compatíveis: seus writers genéricos são
   bloqueados pela nova fronteira, inclusive quando houver operações pendentes.
3. Atualizar `sync-batch` e verificar a disponibilidade da RPC antes de publicar
   o frontend. A ausência da RPC no backend faz o transporte especializado retornar
   erro técnico repetível; a combinação com Edge antiga não é certificada como
   compatível. Clientes novos sem versão de lote não criam o gesto especializado.
4. Atualizar os clientes de forma coordenada, verificar identidade, permissões,
   filas e reconciliação autoritativa e somente então retomar o fluxo. Preservar
   operações pendentes e resultados ambíguos até observação segura do servidor.

A inspeção J10 cobriu somente o perfil dedicado da jornada, não outros perfis.
Não há recuperação automática certificada de fatos parcialmente confirmados pelo
contrato anterior. O controle de deploy da branch J10 em `vercel.json` impede o
preview automático dessa branch; ele não desativa implantação da `main`. Um merge
pode disparar integração de produção do frontend conforme configuração externa,
independentemente da aplicação da migration e da atualização da Edge.

## Sync Sanitário v2

### Identidade e revisão

- UUID real para entidades destinadas ao remoto;
- `client_op_id` identifica a tentativa idempotente;
- `client_tx_id` agrupa a transação do cliente;
- `domain_op_id` identifica a operação de domínio;
- `expected_revision` protege transições concorrentes;
- ledger remoto comprova replay.

### Comandos

- `create_agenda`;
- `replace_agenda_animals`;
- `apply_factual_core`;
- `close_agenda`.

### Resultados do worker

- `APPLIED`;
- `APPLIED_ALTERED`;
- `RETRYABLE`;
- `REJECTED`;
- `CONFLICT`;
- `BLOCKED_DEPENDENCY`.

O worker não transforma timeout em conflito confirmado. Resultado desconhecido ou identidade divergente permanece rastreável e elegível para reconcile seguro.

Terminalidade e retry são decididos por operação:

- `APPLIED` e `APPLIED_ALTERED` são confirmações remotas e não sofrem rollback ou reenvio como fato novo;
- `REJECTED` e `CONFLICT` são terminais;
- `RETRYABLE` permanece transitório;
- `BLOCKED_DEPENDENCY` é terminal somente quando a dependência concreta da mesma gesture terminou em `REJECTED` ou `CONFLICT`;
- dependência retryable, ausente, bloqueada ou ainda não resolvida mantém o dependente transitório.

Uma gesture com resultado misto converge por operação. O retry preserva identidade quando representa o mesmo fato, não remove evidência de rejeição e não duplica operações já aplicadas.

O histórico de rejeições é distinto da contagem operacional de itens a revisar.
A resolução da mesma operação exige correspondência exata de fazenda, gesture e
operação. Uma intenção posterior distinta não demonstra por si só a resolução
da rejeição anterior: sem vínculo demonstrável, o histórico permanece sujeito
a revisão. O operador pode declarar, com justificativa e confirmação explícita,
que não resta ação operacional; a declaração e sua eventual reabertura ficam
no histórico local e não comprovam aplicação. Nenhuma classificação dispensa
operações ou reconciliações pendentes. O Dexie v42 guarda resultados locais de
prévia e persistência por linha; gestos preservam o vínculo com `client_op_id`.
O acompanhamento deriva a confirmação remota da fila e do resultado por operação.

### Dexie e cutover

- schema Dexie v28;
- store factual `event_eventos_animais`;
- manifesto `PREPARED`, `APPLYING`, `APPLIED` e `FAILED`;
- cutover idempotente por domínio/versão;
- ativação com contexto de sync faz backfill idempotente dos históricos externos locais elegíveis, inclusive para manifesto já `APPLIED`;
- preservação das filas de outros domínios;
- feature flag local fail-closed.

### Pull/reconcile

O pull sanitário faz merge não destrutivo. Agenda/animais/closure e núcleo factual são reconciliados sem apagar fatos locais pendentes ou remotos aceitos. Uma operação `apply_factual_core` pendente protege conjuntamente evento, detalhe e relação Evento–Animal, inclusive diante de tombstone remoto parcial.

A Conformidade não é sincronizada como fonte primária. O item 3.13 reconstrói esse read model localmente somente depois do commit completo do pull factual; falha anterior ao merge não grava estado parcial nem dispara recálculo.

Snapshots técnicos e de carência fazem round-trip dentro de `eventos_sanitario.produto_snapshot`. Retry reutiliza o snapshot persistido e o remoto não consulta o catálogo atual para reescrever fato histórico. Correções sanitárias são novos Eventos com identidades próprias e projeção append-only; ramificação permanece conflito explícito.

## Estado de validação

- agenda e `agenda_animais`: implementados, com E2E remoto parcial;
- evento e detalhe: implementados, com E2E remoto pendente;
- retry/replay/idempotência: implementados, com validação remota parcial;
- sucesso parcial: validado localmente, remoto pendente;
- conflito stale de `replace_agenda_animals`: recertificado remotamente em 05/10/2026; multi-dispositivo completo não recertificado.
- movimento de estoque 3.9: implementado e validado localmente;
- recálculo após pull 3.13: implementado e validado localmente;
- produto/fonte 4, correção append-only 5 e carência operacional 6: implementados e validados localmente;
- hardening integrado local de 3.9, 3.13, 4, 5 e 6: executado e aprovado.

`SANITARIO_V2_E2E_PLATFORM_BLOCKED = CLOSED` em 05/10/2026 após PT409, PostgREST 14.18 e E2E remoto stale de `replace_agenda_animals`. Historicamente, `40001` não retornava pelo transporte antes do timeout e o worker recebia `RETRYABLE / SANITARIO_RPC_TIMEOUT`. Ver [evidência canônica](../context/PROJECT_STATUS.md#recertificação-remota-stale-sanitário-v2--05102026). Gate remoto `OFF`, flag `false`, rollout e importação real não autorizados; outras RPCs não foram recertificadas.

Não aumentar timeout nem alterar RPC sem nova evidência.

## Ativação

- staging: `zqloazqzhwauamcejmuz`;
- produção: não alterada;
- gate remoto: desligado;
- feature flag local: `false`;
- rollout: não autorizado;
- fixtures sintéticas residuais: zero.

## Histórico externo/documental 3.8

`external_declared` e `external_documented` usam a fila compartilhada como `standalone_fact`. O registro factual existe em `event_eventos`/`eventos`, mas não é `primary_execution`. Referência e cobertura são validações estruturais; não autenticam o conteúdo documental.

O fingerprint remoto cobre evento, detalhe e relações completos. Alterar referência, cobertura ou snapshot crítico com a mesma identidade gera conflito. O fallback legado de animais só é usado quando não existe relação canônica.

## Lacunas de release F24

A Fase 12 permanece tecnicamente encerrada. O fechamento do blocker externo em 05/10/2026 não a reabre nem encerra F24.

O [closeout F24.3](../review/F24_3_CLOSEOUT_AND_NEXT_PHASE_PLAN.md) certificou localmente
farm-aware replace, reconciliação de fazenda não ativa, recovery `UNKNOWN`, retry genérico,
HTTP 429/`Retry-After`, reconnect, reabertura Dexie e fila heterogênea multi-farm.

Permanecem fora dessa certificação:

- `REAL_PROCESS_KILL = NOT_PROVEN`: kill/restart real com o mesmo perfil persistente;
- stale write de `animais`, CAS server-authoritative, lost ACK replay idempotente e autoridade de relógio caracterizados por F24.4C/F24.4D (`STATE_WINNER_AUTHORITY = SERVER_REVISION_CAS`, `CLOCK_SKEW_BEHAVIOR = CHARACTERIZED_FOR_CRITICAL_SYNC_PATHS`); concorrência transversal dos demais `state_*`, dependências causais sob skew e multi-device físico permanecem na sequência F24.4 (`REAL_PHYSICAL_MULTI_DEVICE = NOT_PROVEN`);
- correlação ponta a ponta entre identidade, tentativa, ACK e reconcile, planejada na F24.5;
- benchmark de fila, IndexedDB, startup, memória e throughput, planejado na F24.6.

O inventário e a classificação por ambiente estão na
[baseline F24.0](../review/F24_RELEASE_READINESS_BASELINE.md). A recertificação remota do
Sanitário v2 continua condicional à estabilidade da plataforma; gates desligados e rollout
não autorizado permanecem obrigatórios.
