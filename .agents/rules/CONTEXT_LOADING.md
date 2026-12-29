# Context Loading — RebanhoSync

Roteador de contexto e seleção de skills. Recebe o bootstrap de entrada definido em `AGENTS.md`; não manda reler a entrada nem reinicia o bootstrap. Use apenas contexto vigente: referências em prompts/skills não exigem releitura. As precedências e invariantes são de `CORE_RULES.md`; comandos/validação são de `rtk.md`; a classificação final é do `rebanhosync-verification-gate`.

## Contexto mínimo e seleção

Comece por arquivos-alvo, testes diretamente relacionados e AGENTS local já identificado no bootstrap. Escolha uma skill principal e no máximo uma skill de apoio, somente por interseção técnica concreta e justificada; não carregar skills por palavra incidental nem abrir todo o catálogo para decidir.

Ponto de intervenção incerto: `repository-context-retrieval`, com busca dirigida antes de leitura ampla. Aplique a reutilização de CORE_RULES.md na busca inicial. Preserve resultados e evidências relevantes ao trocar a skill principal, sem relatório intermediário obrigatório; não acumule skills sob nomes de fases. Não criar documento, handoff, delegação ou pausa de aprovação sem necessidade técnica.

## Rotas dentro de IMPLEMENTATION

Risco crítico prevalece sobre tamanho. Estas rotas não são modos, skills ou gates novos e não ampliam autorização.

| Rota | Execução |
|---|---|
| A — Patch localizado | Agente único por padrão. Inspecionar → corrigir → testar → revisar diff → entregar. Sem plano formal ou documento de fase por padrão; gate breve quando aplicável, com as mesmas evidências. Docs/microcopy/triviais sem delta comportamental recebem checks pertinentes, sem teste artificial. |
| B — Incremento funcional | Delegar seletivamente quando houver tarefas verificavelmente independentes, com alvos de escrita disjuntos e sem disputa por estado. Inspecionar → plano curto na conversa → implementar → testar resultado funcional observável → entregar pelo gate. |
| C — Contrato crítico | Centralizar a escrita no orquestrador quando houver superfície compartilhada ou dependência transacional. Diagnóstico dirigido → patch incremental → testes de falha → revisão proporcional → gate. Preservar idempotência, RLS, concorrência, retries, histórico factual, isolamento e compatibilidade. |

Descoberta, diagnóstico e revisão sem autorização de escrita não corrigem. Em IMPLEMENTATION, ao concluir uma skill ou receber NOT READY no gate, retome a implementação para resolver lacunas autorizadas e viáveis; repita só a verificação afetada. O gate não corrige nem amplia autorização. Condições de encerramento seguem `AGENTS.md`.

### Coordenação e delegação

- Somente o orquestrador delega, com até dois auxiliares simultâneos. Justifique exceções pela independência do trabalho, ganho esperado e capacidade do host. Prefira contexto inicial sem herança do histórico quando disponível. Confirme checkout, baseline e fronteiras de escrita; contexto separado não isola arquivos. A regra de escrita centralizada da rota C vale sempre que houver acoplamento. Serialize conflitos reais; auxiliares podem investigar ou revisar em paralelo quando isso não disputar estado.
- Em cada delegação e devolutiva, preserve diagnóstico e suas incertezas, critérios de aceite, baseline, escopo, arquivos permitidos, contratos, restrições e evidências. Envie e devolva apenas o contexto necessário, com referências, comandos, resultados e trechos pertinentes; use logs integrais somente quando necessários. Delegação não amplia autorização, nem altera contratos, nem substitui evidência comportamental.
- Após duas tentativas sem nova evidência ou progresso, reclassifique a causa e mude a estratégia. Antes de alterar código por um timeout, identifique a operação, o limite atingido, o último progresso observável e se a execução segue ativa; diferencie espera, problema de ambiente/dependência e defeito reproduzível.

### Piloto MA-02

Até o encerramento do piloto MA-02, registre nas próximas entregas reais uma linha no relato do gate existente com identificação e rota, complexidade e seu fator determinante, estratégia e agentes por papel, tempo humano de intervenção, tempo total decorrido, métricas de tokens disponíveis (consumo ou orçamento, com fonte e escopo), retrabalho e resultado do gate. Meça o tempo total do início da execução até a classificação. Marque métricas indisponíveis como tais; cotas da conta e contagens da saída de ferramentas não medem consumo da entrega.

## Catálogo dirigido

Abra somente a linha pertinente, junto da implementação e dos testes afetados. Caminhos partem do repositório; nomes de documentos sem diretório usam a pasta indicada em seu grupo. Skills são resolvidas no catálogo da sessão.

| Necessidade | Skill principal quando aplicável | Contexto necessário |
|---|---|---|
| Identidade/cadastro, entrada/saída, compra/venda ou óbito animal | `animal-cadastro-origem-destino` | `docs/domain/ANIMAIS_TAXONOMIA.md`; `docs/domain/COMPRA_VENDA.md` se envolver negócio; fonte de verdade se tocar estado/read model |
| Parto, pós-parto, mãe-cria e agenda derivada do nascimento | `reproducao-parto-posparto-cria` | `docs/domain/REPRODUCAO.md`; eventos/arquitetura apenas se afetados |
| Movimento físico, lotes/pastos, trânsito/GTA | `movimentacao-transito-conformidade` | `docs/domain/LOTES_PASTOS.md`; eventos, sync ou RLS somente se afetados |
| Execução sanitária, doses, estoque e conclusão de agenda | `sanitario-registro-operacional` | `docs/domain/SANITARIO.md`; não carregar catálogo regulatório para simples formulário |
| Catálogo sanitário oficial, regras/fontes regulatórias e compliance | `sanitario-catalogo-regulatorio-compliance` | `docs/domain/SANITARIO.md` e fontes diretamente pertinentes |
| Dexie, fila/gestures, retry/replay, rollback e reconciliação | `sync-offline-rollback` | `docs/technical/OFFLINE_SYNC.md`; persistência, fila, auth e callers afetados; RLS se houver contrato remoto |
| Schema, migration, RLS, grants, RPC e sync-batch remoto | `migrations-rls-contracts` | Objeto/migration ativa, policies/callers e `docs/technical/SUPABASE_RLS.md`; `docs/technical/TESTING_GATES.md` quando aplicável |
| Hotspot conhecido com responsabilidades misturadas | `harden-module` ou domínio pelo risco dominante | `docs/technical/ARCHITECTURE.md`, fonte de verdade e testes da extração; offline/sync somente se afetado |
| UX/UI ou auth | Método pertinente, sem skill de domínio por padrão | Tela, primitives/tokens e teste; documento pertinente em `docs/ux/UX_PRINCIPLES.md`, `SCREEN_PATTERNS.md` ou `VISUAL_TOKENS.md`; auth: `docs/ux/LOGIN_UX.md` e contrato RLS |
| Financeiro/KPI | Especialização apenas se o fluxo exigir | `docs/finance/KPI_INDEX.md`; `KPI_MATRIX_FULL.md` somente para cálculo/modelagem detalhada |
| Atualização documental autorizada ou drift formal | `reconcile-docs` | Fontes de maior precedência e documentos afetados; status do projeto apenas se o estado atual for necessário |
| Patch concluído aguardando classificação | `rebanhosync-verification-gate` | Diff real, contratos afetados e evidências vigentes; não acionar durante implementação |
| Título/corpo de PR após READY vigente | `prepare-pr` | Template atual e evidência validada; não revalidar, implementar ou fazer merge |

Antes de alterar writers, Eventos, Agenda, `state_*`, sync/retry/reconciliação, read models, bulk ou fluxos operacionais, consultar `docs/architecture/OPERATIONAL_FLOWS.md`. Se a fonte de verdade exigir determinação explícita, consultar `docs/context/SOURCE_OF_TRUTH.md`. Não carregar esses documentos por mera menção.

Em sync/offline e banco/RLS, aplicar os procedimentos das skills pertinentes e a política de compatibilidade e transição de CORE_RULES.md. Testes e checks seguem o risco efetivamente alterado, conforme `rtk.md`.

### Continuidade, consulta e suporte

- Fase/handoff/pendências formais: selecionar os pertinentes entre `docs/review/CURRENT_PHASE_HANDOFF.md`, `ACTIVE_PHASE_PLAN.md`, `LAST_PHASE_RESULT.md`, `OPEN_REVIEW_ITEMS.md`, `docs/context/PROJECT_STATUS.md` e `docs/product/ROADMAP.md`. Abrir plano específico somente se apontado pelo plano ativo. Não transformar roadmap em pendência nem contexto colado em prova.
- Prompts de continuidade: usar somente o correspondente em `.agents/prompts/continuity/`: `START_NOVA_CONVERSA.md`, `UPDATE_FINAL_DE_FASE.md`, `UPDATE_CONTEXTO_EM_ANDAMENTO.md` ou `CHECK_CONTEXT_DRIFT.md`. Referenciar fontes permanentes, repetindo apenas escopo, restrições e aceite específicos.
- Manual/suporte: somente a página da tela ou fluxo em `docs/manuals/screens/` ou `docs/manuals/support/`.

## Superpowers proporcional

Superpowers permanece o método preferencial de engenharia genérica quando disponível; skills locais preservam os contratos específicos. Descobrir pelo catálogo da sessão e ler o SKILL instalado selecionado e referências necessárias. Sem ferramenta de invocação, essa leitura aplica o procedimento; cache/documentação isolados não comprovam ativação. Não inventar comandos nem fixar versão/caminho pessoal no repositório, copiar, instalar ou atualizar o plugin sem autorização. Na ausência, registrar limitação e seguir o fluxo local autorizado.

Selecionar por necessidade, **sem encadeamento universal**:

| Necessidade real | Método |
|---|---|
| Explorar decisão de design ainda aberta | `superpowers:brainstorming` |
| Planejar mudança relevante | `superpowers:writing-plans`; especificação suficiente permite plano curto na conversa |
| Investigar bug | `superpowers:systematic-debugging` |
| Testar comportamento/bug ou caracterizar refatoração | `superpowers:test-driven-development` e referência instalada `writing-good-tests.md` |
| Executar plano existente | `superpowers:executing-plans`; `subagent-driven-development` somente quando delegação for pertinente e permitida |
| Revisão independente necessária | `superpowers:requesting-code-review`; `dispatching-parallel-agents` apenas para trabalhos independentes sem disputa de estado |
| Conferir alegações ainda sem evidência conferida | `superpowers:verification-before-completion`; gate final reaproveita evidências válidas |

`superpowers:using-superpowers` orienta a seleção inicial, subordinada ao bootstrap e à precedência do projeto. Não ativa todas as demais skills. Não reinvoque uma skill vigente nem reinicie seu procedimento por mera retomada ou referência. Encerramento de procedimento não encerra o objetivo autorizado.

Adaptações obrigatórias às instruções genéricas do plugin:

- Não impor plano formal, arquivo de plano, aprovação repetida, worktree, dependências, commits ou limpeza por rotina. Decidir isolamento pelo estado Git; respeitar autorização e recursos do host.
- Observar RED pela causa esperada e GREEN após correção, quando viável; reutilizar RED válido. Refatoração exige caracterização, sem RED artificial. Não apagar trabalho existente para reiniciar TDD nem criar testes artificiais para docs/microcopy.
- Revisão precisa de alvo/baseline explícitos; patch não commitado inclui staged/untracked, não `HEAD..HEAD`. Toda alteração de alto risco exige revisão por alguém distinto do autor, em qualquer rota. Se indisponível, registre a lacuna no gate. Não simular agente nem alterar configuração global para habilitá-lo.
- Reutilizar evidências conforme rebanhosync-verification-gate; repetir só as afetadas ou ausentes. Falha crítica não resolvida impede READY. Validações e autorização seguem `rtk.md` e `AGENTS.md`, não o plugin.
- `prepare-pr` só após READY; integração, publicação e `finishing-a-development-branch` não são continuação automática da entrega.

## Expansão de contexto

Expandir somente diante de lacuna concreta: alvo desconhecido, impacto transversal, conflito código/documentação, contrato factual, arquitetura entre módulos, sync/RLS/migration/RPC efetivamente afetados ou auditoria ampla solicitada. Registrar brevemente dúvida, arquivos já consultados, risco e próximo arquivo necessário, conforme `no-broad-context.md`.

Começar por índices/buscas dirigidas; em auditoria transversal, usar `PROJECT_STATUS.md` e `SOURCE_OF_TRUTH.md` conforme a pergunta. Graphify somente nos casos de `.agents/rules/GRAPHIFY_USAGE.md`, nunca como prova isolada ou fonte superior ao código.

Não carregar por padrão arquivos longos, todo o repositório, todas as rules/skills, manuais/matrizes completos, auditorias/prompts antigos, handoffs substituídos ou arquivos em `.agents/archive/**`, `docs/archive/**`, `.agents/prompts/archive/**` e `supabase/migrations_legacy_pre_baseline/**`. Históricos exigem solicitação ou necessidade comprovada.
