# Mapa Oficial de Fluxos e Contratos — RebanhoSync

Status: **INVARIANTES ARQUITETURAIS NORMATIVAS; snapshots de implementação devem ser revalidados no código e migrations ativos**
Code baseline original: `main@9db4bb9ffeb0bc4d1bc07305cde48132cd638721` (snapshot histórico)

> **Adendo arquitetural proposto — 15/10/2026:** automação Sanitário V2 é **materialização determinística e idempotente de intenção de Agenda**, não execução automática nem processamento contínuo em background. Preservar `fazenda_id`, sessão/owner, versões, concorrência, offline/reconnect e chaves estáveis por alvo+regra+janela; reforços dependem de **Eventos** e não de `state_*`/Agenda. O planejamento pode deixar produto indefinido, mas não pode inferir carência/dose/via. [Política técnica e 20 itens](../review/SANITARIO_V2_POLITICA_AGENDA_CONDICIONAL_20261015.md). Nenhum contrato de writer/sync foi modificado por este adendo. **Ajustes A–E incorporados:** restrição `no_agenda_auto` mantém **todos os três itens de raiva** sem automação até revisão **aprovada e versionada**; vacinas multivalentes (ex.: Fertiguard/Poliguard) exigem composição, janela e histórico compatíveis para **uma única aplicação/Evento** com cobertura multiprotocolo rastreável; B19 concilia períodos federais e somente os prazos estaduais de comprovação preserváveis pelo art. 3º; Agenda genérica não adquire esquema/dose por inferência; relatórios locais e os quatro achados Fallow permanecem **relatados, sem IDs brutos conferidos**. Revisar a [matriz por 20 itens](../review/evidence/SANITARIO_V2_MATRIZ_DECISAO_AGENDA_20261015.csv) junto com a política.

> **Atualização local — 19/10/2026:** plano sanitário e Agendas novas podem convergir
> pela fila/worker canônicos, com CAS, dedup e proteção de pending, após publicação da
> versão e ativação da fazenda. A homologação com dois clientes Chromium é local;
> não habilita produção nem afirma validação em aparelhos físicos. Contrato:
> [Offline/sync](../technical/OFFLINE_SYNC.md#plano-e-agendas-sanitárias-v2).

Document source: `docs/review/evidence/MAPA_FLUXOS_CONTRATOS_REBANHOSYNC_VALIDADO.md`

> Este documento preserva invariantes dos fluxos. Os hashes e patches candidate abaixo são evidência histórica, não baseline da implementação atual. Para comportamento executado, prevalecem código e migrations ativos; a fase e a ativação são registradas em [`PROJECT_STATUS.md`](../context/PROJECT_STATUS.md).

## Atualização dos fluxos — 18/11/2026

As notas de automação de outubro acima são históricas: #285 retirou a geração automática de Agenda. #268 integrou colaboração, fechamento gerencial, tardios e continuidade; #274 integrou o comando neonatal durável. Não reconstruir essas implementações a partir de snapshots antigos.

#302 integra Protocolos da Fazenda e monitoramento → gesto/fila → `sync-batch`/RPC com CAS → pull da configuração confirmada. Avaliação sanitária usa Evento e participantes factuais, correção append-only e reconciliação; não cria produto, estoque ou carência. Controle estratégico é projeção, e junho não materializa intenção.

Na #301 integrada, seleção de estoque exige `sanitario_produto_v2_id` compatível com o produto executado, revalidado no writer e na Edge. Indicadores consultam Eventos/detalhes, participantes e movimentos por fazenda; quantidade aplicada coletiva considera dose por animal, consumo e perda têm classificação separada e deduplicação única. Prévia e indicadores não escrevem fatos, movimentos ou saldo. [estado e evidências](../review/CURRENT_PHASE_HANDOFF.md#consolidação-pós-302-e-validação-da-301--18112026).

## Correspondência técnica produto–classe — atualização de 20/11/2026

Na [#304](https://github.com/maresdeandrade/RebanhoSync/pull/304), o fluxo passa a usar produto comercial → associação curada N:N em `sanitario_produto_class_links_v2` → classe técnica aprovada → requisito de classe/grupo do item. A categoria comercial `sanitario_produtos_v2.classe` não é fonte de classificação técnica. Multivalência é representada por associações distintas, sem criar aplicações ou fatos duplicados.

O catálogo global é pull-only: Supabase/RLS → pull completo ou incremental, incluindo revogações/tombstones e recuperação de cache parcial → store Dexie v37 → seleção e writer local. A validação remota revalida a mesma relação no limite da admissão; a UI não é a única proteção. O snapshot factual congela vínculo, versão e evidência admitidos; histórico/conformidade usam esse fato preservado, sem reinterpretá-lo pelo catálogo atual.

`executed_fact` permanece distinto de autorização prospectiva e comprovação de protocolo. Associação revogada impede novas correspondências, sem invalidar retrospectivamente os fatos históricos. Classificação cadastral não substitui evidência clínica por campo nem autoriza dose, espécie, via ou carência. [Contrato de domínio](../domain/SANITARIO.md#correspondência-produto-classe-publicada--304).

Banco e catálogo foram publicados antes dos clientes dependentes: migrations `20261116010000`, `20261120045339` e `20261120090000`, `sync-batch` v31 e frontend em `ce304edb`. O pull dos 37 vínculos foi confirmado no aplicativo. [Artefato canônico](../review/evidence/SANITARIO_PRODUCT_CLASS_PUBLICATION_20261120.json) e [publicação e limites da Fase 24](../review/CURRENT_PHASE_HANDOFF.md#consolidação-pós-304--20112026); publicação técnica não amplia homologação operacional ou certificações anteriores.

## 1. Escopo e precedência

Este documento registra invariantes arquiteturais e fronteiras dos fluxos. A evidência detalhada permanece no mapa de validação indicado no cabeçalho. Para determinar comportamento implementado, prevalecem o código e as migrations ativas; este documento não substitui inspeção do estado corrente do produto.

Distinção obrigatória:

- **Contrato normativo:** invariantes e fronteiras descritos neste mapa;
- **Implementação:** comportamento efetivamente presente em código e migrations ativos;
- **Estado do repositório:** fase, integração e ativação registrados em [`PROJECT_STATUS.md`](../context/PROJECT_STATUS.md);
- **Histórico/candidate worktree:** snapshot anterior, não baseline atual por omissão.

## 2. Princípios fundamentais

| Conceito | Papel |
|---|---|
| Agenda | Intenção ou tarefa futura. |
| Evento | Fato executado e auditável. |
| `state_*` | Estado atual/read model; não substitui Evento. |
| Protocolo | Regra ou configuração; não comprova execução. |
| Tags, sinais e insights | Auxiliares de UX e consulta; não são fonte crítica. |

## 3. Invariantes arquiteturais

1. Agenda não é histórico.
2. Evento é fato executado.
3. `state_*` não substitui Evento.
4. Protocolo não prova execução.
5. Não criar writer paralelo.
6. Não reconstruir contrato canônico manualmente.
7. Não reenviar operação `APPLIED`.
8. `APPLIED_ALTERED` exige convergência.
9. Não apagar evidência `REJECTED` antes da política de retenção.
10. Não quebrar isolamento por `fazenda_id`.
11. Não transformar sucesso parcial em falha global.
12. Não transformar seleção em quantidade processada.
13. Não escrever em `animais_sociedade`.
14. Não usar tags ou insights como regra crítica.
15. Não calcular carência sem fato e fonte técnica.
16. Venda factual não significa aptidão.
17. Não usar UI como fronteira única de autorização.
18. Writes de domínio não usam `db.*.put` diretamente.
19. Retry do mesmo comando preserva identidade.
20. Correção factual recebe nova identidade quando aplicável.
21. Tombstone remoto não pode ressuscitar entidade operacional.
22. Detail factual necessário ao read model precisa de caminho explícito de convergência.
23. `UPDATE` de `animais` exige revision remota conhecida e conflito stale terminal.

## 4. Pipeline operacional comum

```txt
UI
→ validação
→ builder/command
→ createGesture
→ transação Dexie
→ queue_gestures + queue_ops
→ sync
→ resultado por operação
→ reconcile/pull
→ read model
→ consumidor
→ reload
```

Camadas inexistentes em um fluxo devem ser registradas como `NÃO APLICÁVEL`. Pull, reconcile e materialização interna podem escrever diretamente em stores Dexie porque não são writers de domínio originados pela UI.

## 5. Fontes de verdade

| Pergunta | Fonte |
|---|---|
| O que aconteceu? | `eventos` + detail factual aplicável. |
| Qual é o estado atual? | `state_*` correspondente. |
| O que está pendente? | Agenda aberta/read model de agenda. |
| Qual regra está configurada? | Protocolo/configuração. |
| A operação sincronizou? | Gesture, op e resultado técnico de sync. |
| O fato é apto para decisão crítica? | Evento + detail + fonte técnica explícita, conforme domínio. |

Status técnico de sync não transforma intenção em fato nem comprova aptidão operacional.

## 6. Animais

`state_animais` contém identidade e estado operacional corrente. Criação, edição, importação e transições usam operações sobre a tabela remota `animais`, materializadas localmente em `state_animais`.

Para `UPDATE` genérico, `revision` é a versão remota autoritativa e `expected_revision` é
persistida com a operação antes da mutação otimista. O remoto aplica CAS por PK + `fazenda_id`
+ revision. Mismatch retorna `STATE_REVISION_CONFLICT`; cliente sem revision falha de modo
fechado. Replay da mesma identidade é resolvido antes do CAS. Esse contrato não cobre todos os
`state_*` nem transforma revision em fato histórico.

Mudanças factuais de movimentação, compra, venda, pesagem, ECC, reprodução ou sanidade exigem Evento e detail quando o contrato do domínio assim determinar. Retry não pode duplicar identidade. Toda leitura operacional deve confirmar `fazenda_id`.

## 7. Lotes

`state_lotes` representa lote corrente e seus vínculos operacionais. Cadastro e edição usam o writer canônico. Mudanças de ocupação por animais são fatos de movimentação; não devem ser simuladas apenas por edição silenciosa do lote ou do animal.

A edição lê o lote na fazenda ativa. A linha do tempo preserva vínculos explícitos de origem e destino do movimento; a associação indireta de outros eventos ao lote exige intervalo de ocupação conhecido. A listagem e o detalhe usam o mesmo peso final observado a partir de evidências de pesagem e ocupação qualificadas; ausência ou conflito não produz valor numérico.

Exclusão de lote: `NÃO APLICÁVEL` no código atual.

## 8. Pastos

`state_pastos` representa o cadastro e estado atual do pasto. O vínculo atual lote–pasto pertence ao read model, enquanto a mudança física usa fato de movimentação quando prevista pelo fluxo.

A edição de pasto lê o registro na fazenda ativa e envia atualização parcial dos campos alterados; campos opcionais não editados preservam seus valores, inclusive nulos, e campos opcionais editados podem ser limpos. A avaliação de pastagem é Evento factual com detalhe vinculado ao pasto; não modifica por si só a ocupação nem confirma capacidade estimada.

Exclusão de pasto: `NÃO APLICÁVEL` no código atual.

## 9. Movimentações

Animal→Lote usa `buildEventGesture` → `createGesture` para persistir um único comando
`movement_v1/apply_animal_lot` na fila existente. O submit captura snapshot conhecido ou
selector `after_movement`, identidade e digest; não consulta o servidor nem incrementa
token/head local. Evento/detail e projeção otimista são materializados localmente, sem
operações genéricas correspondentes na fila remota. O worker transporta o comando original
para `apply_animal_lot_movement_v1`, preserva receipt original e reconcilia resultado efetivo
por obrigação durável e pull autenticado de animais/eventos/detail. Pending não é sucesso
de estado; conflito exige pull e nova intenção explícita. `history_only` não move o animal.

Lote→Pasto usa o comando especializado `movement_lot_pasture_v1` na fila canônica:
a RPC verifica papel, origem e versão, registra Evento e detalhe e altera lote e
ocupação na mesma transação. Identidades permanecem estáveis em retry e replay;
conflito de projeção preserva o fato e não muda o estado. O ACK mantém a operação
em `RECONCILE` até a instalação autoritativa e a conclusão da obrigação na mesma
transação local. Escritas genéricas incompatíveis são bloqueadas no banco; edição
cadastral do lote e complementos factuais vinculados mantêm seus próprios contratos.

Na inclusão coletiva operacional, animais e destino são relidos na confirmação. O chamador solicita também verificação de elegibilidade na mesma transação Dexie que grava gesto e projeção: se a elegibilidade mudar, o gesto inteiro é abortado antes da gravação e a seleção deve ser revista. Essa opção não altera o tratamento de comandos históricos ou de fatos já confirmados; o servidor continua responsável por resolver conflitos de estado remoto.

O writer genérico Animal→Lote é bloqueado no `sync-batch` e em INSERTs diretos no banco;
somente o executor privado da RPC especializada pode gravar esses fatos. Cadastro inicial,
Lote→Pasto e outros domínios preservam suas boundaries. A identidade de transporte
(`fazenda_id`, `event_id`, `client_op_id`, `client_tx_id`) é retornada separadamente do
receipt original, inclusive em rejeição, divergência de identidade e falha de infraestrutura.

`animais.lote_id` é o estado atual; `movement_version` é o token server-authoritative
da validade da projeção e `movement_head_event_id` aponta sua proveniência factual.
Evento/detail constituem o histórico de domínio. Receipt é resultado técnico imutável;
effect decision é decisão técnica posterior append-only, sem substituir esse histórico.

ACK não libera a proteção local de operações `RECONCILE`. Replace substitui somente os
registros da fazenda consultada. Reconciliação captura operações e geração da obrigação
antes das leituras, observa estado/fatos/efeito necessários e instala os resultados junto
da conclusão das operações capturadas na mesma transação Dexie. ACK posterior permanece
protegido e exige outro ciclo; não há terminalização por timestamp ou por lista tardia.

A migração local Dexie v32 invalida bundles
antigos incompatíveis com evidência de rejeição e obrigação de pull, sem fabricar selectors.
Venda/óbito/retirada mantêm seus writers de elegibilidade existentes. O contrato certificado
e os limites locais constam na seção 18 da [F24.4E2](../review/F24_4E2_MOVEMENT_EVENT_STATE_CONVERGENCE.md).

Lote→pasto mantém seu contrato independente via `buildEventGesture` e produz:

- Evento-base em `event_eventos`;
- detail em `event_eventos_movimentacao`;
- atualização do estado atual do lote quando explicitamente solicitada;
- uma gesture agregada quando a ação é coletiva.

Origem e destino devem ser explícitos. O Evento preserva o fato; `state_*` responde apenas onde o animal/lote está agora.

## 10. Occupancy

Pipeline obrigatório:

```txt
buildAnimalOccupancyTimeline
→ AnimalOccupancyPeriod
→ buildWeightGainForOccupancy
→ buildEccMetricsForOccupancy
→ buildLoteOccupancyMetrics / buildPastoOccupancyMetrics
```

Fontes:

- estado atual de animais, lotes e pastos;
- movimentações factuais;
- pesagens;
- ECC.

`AnimalOccupancyPeriod` exige `weightStatus` e `eccStatus`. Os estados `empty`, `partial`, `complete` e `bloqueado` não podem ser substituídos por zero factual. É proibida uma reconstrução manual parcial equivalente em consumidores.

## 11. Agenda

Agenda representa intenção futura. Fechamento, cancelamento ou dispensa são estados administrativos e não criam fato por si mesmos.

Execução só é histórica quando existe Evento compatível e seus details obrigatórios. Agenda concluída sem Evento não alimenta KPI factual.

## 12. Sanidade

Execução sanitária usa Evento, detail sanitário e relações factuais aplicáveis. Agenda sanitária permanece intenção. Estoque e carência dependem do fato executado e de fonte técnica explícita.

Correções são novos fatos conforme o contrato sanitário; não reescrevem silenciosamente o histórico. Conformidade é read model derivado e não fonte primária.

## 13. Reprodução

Reprodução factual usa Evento e `eventos_reproducao`. O estado derivado não substitui o episódio factual.

`eventos_reproducao` possui caminho especializado por `pullReproductionDiagnosisState`, incluindo cursor, proteção de pendência e refresh pós-sync para os tipos sincronizados. Não deve ser presumido equivalente ao pull genérico.

### Conclusão D7/D30/desmame — B02/A05

`AnimalCriaInicial.handleJourneyMilestone` chama `registerCalfJourneyGesture`. Uma
intenção existente (`fazenda_id` + ID da Agenda) admite um único comando local,
com UUID estável de transação e Evento. A transação Dexie externa serializa a
consulta e envolve o `createGesture` real: fila, fatos, detalhes, projeções e
`queue_gestures.calf_journey_command` são confirmados ou abortados juntos.
O marcador guarda apenas identidade/horário; payload e revisões permanecem nas
operações existentes e os fatos nas tabelas de Eventos. Não há nova store/writer.
No desmame, “manter lote” resolve o destino efetivo do estado atual da cria dentro
da transação, antes do builder, sem gerar movimento nem alterar comandos persistidos.

Repetição consulta a gesture antes de reconstruir qualquer operação; horário,
payload, IDs de operação, CAS e base/digest do movimento permanecem os persistidos.
ACK não causa recriação de operações removidas. Rejeição/conflito/erro exige a
recuperação explícita da Sincronização, sem rebase ou retry implícito pela ficha.
Execuções legadas por `source_task_id` são reconhecidas sem tradução; intenção
encerrada ou vínculo factual incompleto não autoriza outro Evento. Nova medição
ou correção usa o fluxo existente de novo Evento/intenção, preservando o anterior.

Auth termina antes da transação; contexto e ownership são conferidos durante a
materialização. A UI informa persistência local/resultado pendente, sem prometer
confirmação remota. Testes locais cobrem UI, concorrência, aborto transacional,
reabertura Dexie, lost ACK e resposta parcial pelo worker real com transporte
simulado. Não comprovam kill real, múltiplos dispositivos ou convergência remota;
receipt de movimento e obrigação pendente continuam distintos de reconciliação.

## 14. Sociedade pecuária

Writers atuais usam `sociedades_pecuarias` e `sociedade_animais`. `animais_sociedade` é superfície legada somente para compatibilidade de replay/rollback.

Novos writes em `animais_sociedade` são proibidos.

## 15. Comercial

Compra e venda usam comando composto canônico:

- uma gesture;
- uma operação remota `commercial_operation_v2`;
- um Evento comercial por operação;
- snapshot/IDs de animais congelados;
- aplicação atômica no contrato composto.

Compra cria os animais previstos. Venda individual ou em lote atualiza estado e preserva um fato comercial. Não há sucesso parcial por animal dentro do comando composto. Conflito preserva comando/evidência; retry reutiliza identidade.

Venda factual não declara aptidão sanitária, regulatória ou comercial.

## 16. Financeiro

O fluxo financeiro factual usa `eventos` + `eventos_financeiro`. Compra/venda financeira pode também produzir alterações de animais e pesagens, conforme o plano construído.

`finance_transactions` é outro read model financeiro; não substitui `eventos_financeiro` nem é escrito automaticamente por todo fato comercial.

`eventos_financeiro` integra o pull padrão, o refresh pós-sync e a proteção de pending por `evento_id`.

## 17. ECC, pesagem e nutrição

ECC, pesagem e nutrição são fatos distintos e não devem ser presumidos equivalentes.

| Superfície | Pull atual | Refresh pós-sync | Proteção de pending | Chave factual |
|---|---|---|---|---|
| `eventos` | PADRÃO | quando Evento/agenda relacionada é tocado | sim | `id` |
| `eventos_movimentacao` | PADRÃO via `STANDARD_EVENT_DETAIL_REMOTE_TABLES` | sim | sim, por `evento_id` | `evento_id` |
| `eventos_nutricao` | PADRÃO | não integra a lista padrão de details de refresh | não explícita no helper factual atual | `evento_id` |
| `eventos_comercial` | PADRÃO; também converge no fluxo comercial composto | sim no fluxo comercial | sim | `evento_id` |
| `eventos_ecc` | PADRÃO | sim | sim | `event_id` |
| `eventos_pesagem` | PADRÃO | sim | sim | `evento_id` |
| `eventos_financeiro` | PADRÃO | sim | sim | `evento_id` |
| `eventos_reproducao` | ESPECIALIZADO | especializado | especializada | `evento_id` |
| `eventos_animais` | ESPECIALIZADO no cutover sanitário v2 | especializado | sim | `evento_id` |

A revisão histórica registrada na fonte de evidência descreveu correções de convergência para `eventos_ecc`, `eventos_pesagem` e `eventos_financeiro` em candidate worktree. Isso não comprova a implementação no head atual. No contrato descrito, `APPLIED` e `APPLIED_ALTERED` devem convergir para os stores locais correspondentes, sem sobrescrever detalhe local pendente e sem atravessar fazendas; valide o comportamento vigente em código e testes.

`eventos_movimentacao` integra `STANDARD_EVENT_DETAIL_REMOTE_TABLES` e, por propagação, o pull padrão, a proteção de pending e o refresh pós-sync. O round-trip remoto e a reconstrução após clean install foram comprovados no B4.

## 18. Importação

Import V2 usa:

```txt
preview determinístico
→ linhas válidas/rejeitadas/conflitantes
→ chunks de até 100
→ persistImportV2Preview
→ createGesture por chunk
→ op por linha válida
```

Animais, lotes e pastos não criam Evento durante importação cadastral. IDs de gesture/op são determinísticos por fazenda, importação, chunk e linha. Falha de um chunk não desfaz chunks aplicados; retry reutiliza identidade.

A Importação V2 processa progenitores antes das crias para satisfazer dependências genealógicas.
A reconciliação de rejeição corresponde à operação exata da importação, mantendo a rejeição
original separada de uma aplicação posterior de outra operação sobre o mesmo animal.
A unicidade normalizada é protegida localmente por transação e `fazenda_id`; a constraint
remota exata não foi ampliada e não certifica colisões normalizadas concorrentes entre dispositivos.

## 19. Operações bulk

Contrato obrigatório do bulk:

```txt
selected
→ revalidate
→ processed
→ operations
→ feedback(processed)
```

Quantidades distintas:

- selecionado;
- elegível;
- processado/enfileirado;
- aplicado remotamente;
- rejeitado.

Em `AdicionarAnimaisLote`, `processedAnimalIds` é preenchido somente para animais que geram as operações canônicas. O feedback usa `processedAnimalIds.length`. Zero processados não gera sucesso. Descartados não geram Evento, detail nem atualização de animal.

## 20. Exclusões

### Animal

```txt
AnimalEditar.handleDelete
→ confirmação
→ createGesture
→ OperationInput DELETE animais
→ before_snapshot
→ deleted_at otimista
→ remoção física de state_animais pela UI
→ queue
→ DELETE remoto materializado como tombstone
→ reconcile/pull
```

`REJECTED` restaura o snapshot e mantém evidência técnica. `APPLIED` consome a op. Pull de tombstone não pode ressuscitar o animal como ativo. Reload offline mantém a ausência operacional e a fila pendente.

Proteções normativas: `AnimalEditarDelete.test.tsx` e `animalDeletionFlow.test.ts`.

### Lote e pasto

- excluir lote: `NÃO APLICÁVEL`;
- excluir pasto: `NÃO APLICÁVEL`.

## 21. Offline, sync e retry

### Reload no mesmo dispositivo

Dexie e queue sobrevivem ao reload. Estado otimista e operações pendentes permanecem disponíveis.

### Instalação limpa ou outro dispositivo

Reconstrução depende das superfícies incluídas em pull padrão ou especializado. Não presumir que todo store Dexie possui convergência remota equivalente.

### Resultados

| Resultado | Contrato |
|---|---|
| `APPLIED` | Confirmado, removido da fila e nunca revertido por rejeição de outra op. |
| `APPLIED_ALTERED` | Confirmado com forma canônica alterada; exige pull/convergência. |
| `RETRYABLE` | Transitório; preserva identidade. |
| `REJECTED` | Terminal; rollback somente do não aplicado e evidência retida pela política vigente. |
| `CONFLICT` | Terminal conforme o domínio. |
| `BLOCKED_DEPENDENCY` | Terminal apenas quando a dependência concreta é terminal. |

Retry do mesmo comando preserva `client_tx_id` e `client_op_id`. Correção factual usa nova identidade quando o domínio exige novo fato.

### Concorrência cross-device e CAS (animais/UPDATE)

Quando dois clientes emitem `UPDATE` concorrente sobre a mesma revisão:
```txt
Cliente A (offline, rev=N)  ──[reconnect]──► CAS aplica (rev=N+1) ──► APPLIED
Cliente B (offline, rev=N)  ──[reconnect]──► CAS falha (stale)    ──► STATE_REVISION_CONFLICT (terminal)
Cliente B                   ──[pull]───────► recebe rev=N+1       ──► reconcilia projeção local
Cliente B (nova intenção)   ──[novo gesto]─► nova op (rev=N+1)    ──► APPLIED (rev=N+2) ──► convergência
```
A ordem de reconexão é simétrica: quem reconecta primeiro vence o CAS. Timestamps do cliente não decidem o vencedor (`STATE_WINNER_AUTHORITY = SERVER_REVISION_CAS`).

### Replay de lost ACK

Em caso de sucesso remoto com perda de rede antes do cliente receber o ACK:
```txt
Cliente ──[sync op_1]──► Servidor aplica (rev=N+1) ──[ACK perdido na rede]──x Cliente
Cliente ──[replay op_1 com mesma identidade]────────► Servidor reconhece ledger ──► Sucesso (sem reaplicar)
```
Nenhuma segunda mutação ocorre e nenhum incremento espúrio de revisão é gerado.

### Farm switch com pendências

Trocar a fazenda ativa preserva operações pendentes no IndexedDB da fazenda anterior. Pulls da nova fazenda não tocam a fila nem contaminam os estados da fazenda inativa. Ao retornar à fazenda original, a fila retoma o sync preservando identidades e revisões esperadas.

### Relógio local e agendamento de retry

Campos `next_attempt_at` e `created_at` afetam apenas a fila local do cliente. Clock skew pode antecipar ou postergar temporariamente o retry, mas não altera identidades, não reabre conflitos terminais e restaura a elegibilidade normal imediatamente após o relógio ser corrigido.

## 22. Writers canônicos

| Writer/compositor | Uso |
|---|---|
| `createGesture` | Writer local-first genérico, fila e aplicação otimista. |
| `buildEventGesture` | Composição canônica de Evento-base, detail e estado aplicável. |
| `persistImportV2Preview` | Orquestra chunks determinísticos sobre `createGesture`. |
| `buildCommercialOperationGesture` | Comando comercial composto e atômico. |
| comandos sanitários v2 | Agenda, execução factual e fechamento com papéis separados. |

Componentes React podem orquestrar, mas não criar um writer paralelo. Escrita direta em Dexie só é válida para infraestrutura interna de pull, reconcile, rollback, cutover ou materialização prevista.

## 23. Read models, selectors e builders

Read models respondem estado ou agregação, nunca reescrevem o fato:

- occupancy usa timeline, peso e ECC canônicos;
- conformidade sanitária deriva de fatos e regras;
- peso atual confiável exige fonte factual explícita;
- estado comercial do animal não substitui Evento comercial;
- selectors devem respeitar fazenda ativa e tombstones.

Builders canônicos devem ser reutilizados. Consumidores não podem duplicar parcialmente a mesma regra para obter resultado “equivalente”.

## 24. Contratos legados

- `animais_sociedade`: compatibilidade de replay/rollback; novos writes proibidos;
- campos e fallbacks legados podem ser lidos apenas onde o contrato atual prevê;
- compatibilidade não autoriza criar nova fonte de verdade;
- código arquivado e migrations legadas não são contrato operacional atual.

## 25. Matriz Writer → Truth → Reader

| Fluxo | Writer | Truth factual | Estado/read model | Readers principais |
|---|---|---|---|---|
| Cadastro animal | `createGesture` | NÃO APLICÁVEL | `state_animais` | Animais, detalhes, seletores |
| Movimentação | `buildEventGesture` + `createGesture` | Evento + `eventos_movimentacao` | animal/lote/pasto corrente | detalhes e occupancy |
| ECC | `buildEventGesture` + `createGesture` | Evento + `eventos_ecc` | métricas derivadas | AnimalDetalhe e occupancy |
| Pesagem | `buildEventGesture` + `createGesture` | Evento + `eventos_pesagem` | peso/GMD derivados | detalhes, relatórios e occupancy |
| Nutrição | Evento + consumo opcional | Evento + `eventos_nutricao` | estoque quando aplicável | Eventos e Insumos |
| Financeiro | plano financeiro + `createGesture` | Evento + `eventos_financeiro` | animais/read models financeiros | Financeiro, Eventos, relatórios |
| Comercial | comando composto | Evento + `eventos_comercial` | `state_animais` | animais e histórico comercial |
| Sanidade | comandos/builders sanitários | Evento + detail sanitário | conformidade/estoque/carência | Central, detalhes e agenda |
| Reprodução | builder/comando reprodutivo | Evento + `eventos_reproducao` | estado derivado | detalhes e dashboards |
| Import V2 | `persistImportV2Preview` | NÃO APLICÁVEL | stores cadastrais | listas e detalhes |

## 26. Testes como contrato

| Invariante | Testes que protegem |
|---|---|
| Pull e pending de ECC/pesagem/financeiro | `factualDetailsPull.test.ts` |
| Refresh após `APPLIED`/`APPLIED_ALTERED` | `factualDetailsSyncRefresh.test.ts` |
| Bulk selecionado ≠ processado | `AdicionarAnimaisLote.test.tsx` |
| Handler de exclusão | `AnimalEditarDelete.test.tsx` |
| Delete, reload, rollback, pull e retry | `animalDeletionFlow.test.ts` |
| Sucesso parcial e identidade | `syncPartialBatch.test.ts` |
| Revision, stale write e CAS de animais | `stateExpectedRevision.characterization.test.ts`, `stateConflictConcurrency.test.ts` e `stateConflictSyncBatch.e2e.test.ts` |
| Isolamento em detalhes | `detailFarmIsolation.test.ts` |
| Timeline, peso e ECC de occupancy | `src/features/occupancy/__tests__/*` |
| Import V2 | `importV2.test.ts`, `importV2Persistence.test.ts`, `importV2CreateGesture.test.ts` e E2Es das três telas |
| Comercial composto | `commercialOperationCommandV2.test.ts`, `commercialPurchaseSyncWorker.test.ts`, `commercialPurchasePull.test.ts` |
| Reprodução | testes de `remoteSync`, registro, correção e finalização reprodutiva |
| Sanitário | testes de execução, agenda v2, pull, compliance, estoque e carência |

Testes são proteção executável do contrato, não substitutos da fonte de verdade implementada.

## 27. Divergências conhecidas no snapshot validado

As contagens e limitações abaixo registram o escopo da revisão da fonte de evidência, não uma auditoria integral do código atual. Não comprovam ausência de divergências no head integrado presente; verifique código, migrations e testes pertinentes.

No escopo daquele snapshot:

- P0: 0;
- P1: 0;
- P2: 0;
- P3: 0.

Limitações identificadas, sem classificação automática como defeito atual:

- superfícies especializadas não devem ser tratadas como equivalentes ao pull genérico;
- `queue_rejections` é evidência operacional temporária e segue política de retenção.

Warnings de React Router, Browserslist, chunks e import dinâmico não são divergências operacionais deste mapa.

## 28. Invariantes para novos patches

Antes de alterar um fluxo:

1. identificar writer, truth, read model, consumidores e caminho de reload;
2. declarar unidade de gesture, op e Evento;
3. preservar sucesso parcial e rollback seletivo;
4. demonstrar idempotência e identidade de retry;
5. demonstrar isolamento por fazenda;
6. indicar pull padrão, especializado ou `NÃO APLICÁVEL`;
7. proteger pending local quando houver convergência remota;
8. incluir teste específico do invariável alterado;
9. não ampliar contrato por inferência;
10. registrar limitação quando uma camada não existir.

## 29. Regras para atualização deste documento

- Código e migrations ativas têm precedência factual.
- Atualizar este contrato somente após delta funcional/arquitetural validado.
- Preservar a auditoria detalhada no documento-fonte; não copiar toda a narrativa para cá.
- Registrar separadamente code baseline, candidate worktree e document revision.
- Não atribuir hash a worktree não commitado.
- Mudança durável de fonte de verdade, sync, RLS/RPC ou writer pode exigir ADR.
- Executar ao menos `git diff --check` e `pnpm run gates:docs`.
- Alterações funcionais exigem testes proporcionais ao risco antes de atualizar o status.
