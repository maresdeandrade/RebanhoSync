# RTK — Execução e Validação no RebanhoSync

## Princípio

`rtk` é um wrapper opcional.

Quando estiver disponível e suportar o comando:

```bash
rtk <comando>
```

Quando não estiver disponível, executar diretamente o comando nativo previsto pelo projeto:

```bash
pnpm ...
node ...
graphify ...
git ...
```

**A ausência de `rtk` não bloqueia comandos disponíveis diretamente no ambiente.**

Nunca inventar comandos ou declarar sucesso sem saída confirmatória.

---

## Estado inicial

Antes de alterar código:

```bash
git status --short --untracked-files=all
git diff --name-only
git diff --cached --name-only
```

Quando necessário:

```bash
git diff
git diff --cached
git diff --check
```

`git diff` não inclui arquivos untracked.

---

## pnpm

Confirmar primeiro:

```bash
node -p "require('./package.json').packageManager || 'sem packageManager'"
pnpm --version
corepack --version
```

### Com `rtk`

```bash
rtk pnpm test
rtk pnpm run lint
rtk pnpm run build
```

### Sem `rtk`

```bash
pnpm test
pnpm run lint
pnpm run build
```

Teste específico:

```bash
pnpm test -- caminho/do/teste.test.ts
```

Teste por nome:

```bash
pnpm test -- -t "nome do teste"
```

Usar o mesmo fallback direto quando `rtk` não estiver disponível.

---

## Validação proporcional

### Documentação / prompt / skill

```bash
git status --short --untracked-files=all
git diff --check
```

### Patch localizado

```bash
pnpm test -- caminho/do/teste.test.ts
```

### UI / componente

```bash
pnpm test -- caminho/do/componente.test.tsx
pnpm run lint
```

### Domínio crítico

Exigir testes focados de comportamento e modos de falha do contrato alterado. Selecionar lint/build conforme impacto real (tipos, imports, integração ou empacotamento) e critérios de aceite; não executar build por mera menção a domínio crítico.

### Entrega ampla

```bash
pnpm run lint
pnpm test
pnpm run build
```

Executar apenas validações proporcionais ao risco e ao escopo.
Para correções de comportamento, demonstrar relação do teste com o defeito e resultado esperado; lint/build isolados não são evidência funcional. Reutilizar resultados e revisão quando patch, baseline e condições relevantes forem os mesmos. Repetir somente o que uma mudança ou lacuna técnica possa invalidar. Build, E2E, Supabase e suíte ampliada não são passos automáticos.

---

## Supabase / RLS / RPC / sync

Somente quando o arquivo existir e o escopo tocar esses contratos:

```bash
node scripts/codex/validate-supabase-baseline-functional.mjs
```

Não inventar scripts.

---

## Scripts Codex

Confirmar existência e parâmetros antes da execução.

### Docker local e fixtures descartáveis

- Use Docker somente quando a validação exigir integração real; não crie uma
  stack por worktree. Reutilize o ambiente compatível quando isso preservar
  isolamento e concorrência e inicie apenas os serviços necessários.
- Use o provisionador gerenciado específico existente; uma execução deve
  identificar e descartar seus próprios recursos em sucesso e falha, verificar
  o descarte e preservar ambientes persistentes, recursos externos e de outras
  execuções. A retenção deve ser excepcional e justificada. Não use prune global.
- Sem provisionador adequado, não execute `docker run/create`, criação de rede
  ou `supabase start` descartável por comando avulso antes de definir propriedade
  inequívoca, descarte verificável e recuperação segura de interrupções. Nome,
  idade e estado encerrado não autorizam adotar ou excluir recursos.
- Para os harnesses V3 HTTP e SQL com `V3_BOOTSTRAP=1` e a entrada gerenciada
  C02, a recuperação local é executada antes do provisionamento. Ela atua somente sobre registros próprios
  da mesma máquina e contexto Docker, protegidos por lock; registros inválidos,
  ativos, de outra origem ou com falha são preservados e reportados. Operações
  interrompidas mantêm registro para reconciliações posteriores de recursos
  tardios. Se houver subprocesso possivelmente ativo ou registro antigo sem
  controle de dependentes, preserve recursos e registro para análise; não os
  remova apenas por idade ou PID. Os registros ficam em
  `%LOCALAPPDATA%/RebanhoSync/docker-v3-runs` no Windows e em
  `~/.local/share/RebanhoSync/docker-v3-runs` quando `LOCALAPPDATA` não existe;
  incluem identificador, tipo, contexto, PID e hora do proprietário, contagem
  de dependentes e incerteza. O subprocesso C02 supervisionado registra também
  estado e PIDs; após seu encerramento normal comprovado, a recuperação pode
  descartar os recursos próprios. Sem essa prova, inclusive em término anormal,
  preserve-os. Os demais dependentes não são identificados individualmente.
  Para reconciliação manual, confira o UUID e contexto do registro, identifique
  por label e ID completo os recursos, seus mounts e dependências, e comprove
  por evidências externas que não há subprocesso nem operação pendente. Só então
  descarte os recursos autorizados, verifique a ausência e trate o registro; se
  não for possível comprovar, preserve ambos. Outros provisionadores
  mantêm seus contratos próprios e não são cobertos automaticamente por esse
  mecanismo. Verifique o inventário após ciclos equivalentes.

Exemplos previstos:

```powershell
powershell -File scripts/codex/preflight.ps1 -Paths "<path1>","<path2>"
```

```powershell
powershell -File scripts/codex/validate.ps1 -Profile focused -TouchedPaths "<path1>","<path2>" -TestPaths "<teste>"
```

Não adaptar parâmetros sem ler o script ou documentação correspondente.

### Contrato de `validate.ps1`

- `docs`: somente `AGENTS.md` e Markdown sob `.agents/` ou `docs/`; executa `pnpm run gates:docs`, que já inclui a auditoria de agentes. Rejeita qualquer alteração real fora dessa lista e opções de teste/lint/build.
- `focused`: exige testes ou lint explícitos; rejeita build. Para comportamento, testes pertinentes são necessários para sucesso completo.
- `standard`: testes/lint explícitos e build opcional conforme risco; não amplia automaticamente a suíte. Lint/build sem testes em escopo não documental resulta em validação parcial.
- Escopo exclusivamente documental em `focused`/`standard` deve usar `docs`; lint de Markdown possivelmente ignorado não substitui checks de governança.
- `full`: contrato fixo lint + suíte completa + build; exige `-ConfirmFull` e autorização explícita. Testar seu despacho em fixture não autoriza executá-lo no projeto.

`TouchedPaths` é informativo: o script sempre inspeciona a união com staged, unstaged e untracked, inclusive remoções e ambos os lados de renomes. Lista parcial é reportada e impede sucesso completo. Não existe exclusão de deltas preexistentes para esconder risco; o gate distingue esses deltas da entrega pelo baseline observado.

Saídas: `Validation OK` (exit 0) indica que as verificações solicitadas passaram; `Validation PARTIAL` (exit 2) indica checks executados com lacuna funcional/escopo incompleto; `Validation NONE` (exit 2) indica ausência de checks ou de patch. Comando falho ou solicitação inválida termina com erro não zero, sem OK. Diff vazio, mesmo com `TouchedPaths`, não comprova commit: revisar intervalo com base explícita no gate.

O script verifica existência/contenção dos caminhos de teste/lint, mas não prova relevância nem cobertura. Registre essa relação no gate; `rebanhosync-verification-gate` permanece a autoridade final e não admite READY com verificação crítica ausente.

---

## Graphify

Seguir:

```text
.agents/rules/GRAPHIFY_USAGE.md
```

### Com `rtk`

Se `rtk` estiver disponível e suportar Graphify:

```bash
rtk graphify query "<pergunta>"
rtk graphify explain "<conceito>"
rtk graphify path "<A>" "<B>"
rtk graphify update .
```

### Sem `rtk`

```bash
graphify query "<pergunta>"
graphify explain "<conceito>"
graphify path "<A>" "<B>"
graphify update .
```

A ausência de `rtk` não significa indisponibilidade do Graphify.

---

## Relato de validação

Usar:

```text
Validações executadas:
- comando: <comando>
- resultado: passou/falhou
- observação: <warning ou limitação relevante>

Validações não executadas:
- comando: <comando esperado>
- motivo: <razão objetiva>
```

Separar:

* falha nova;
* warning preexistente;
* validação não executada.

---

## Segurança

* Não executar comandos destrutivos sem autorização.
* Não usar `--force`, `reset`, `clean` ou `rebase` sem autorização explícita.
* Não alterar migration, seed, RLS, RPC ou testes fora do escopo.
* Não modificar testes apenas para fazê-los passar.
* Não considerar arquivos untracked revisados apenas porque `git diff` está limpo.
* Não mascarar falhas.
