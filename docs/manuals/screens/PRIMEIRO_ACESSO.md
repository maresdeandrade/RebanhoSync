# Primeiro acesso e primeira fazenda

Atualizado em: 2026-12-01

**Disponibilidade:** este capítulo descreve fluxos validados no candidato local, ainda sem integração ou publicação remota. Consulte o [estado do projeto](../../context/PROJECT_STATUS.md#estado-atual).

## Para que serve e onde começar

Use este fluxo para criar sua conta, entrar e iniciar uma propriedade. Na tela de entrada, use **Entrar** ou o link **Cadastre-se aqui**. Quem recebeu um convite deve começar pelo link recebido e seguir o [guia de Equipe](./EQUIPE_CONVITES.md).

## Quem pode usar

O cadastro cria uma conta pessoal. Criar uma fazenda exige que sua conta esteja habilitada para isso; a ação **Criar nova fazenda** aparece conforme essa permissão. Ter conta não concede acesso às propriedades de outras pessoas.

## Como criar a conta e entrar

1. Abra **Cadastre-se aqui**.
2. Preencha **Nome**, **E-mail** e **Telefone**. Esses campos são exigidos no cadastro atual. Informar telefone não equivale a verificar o número para aceitar convites.
3. Informe **Senha** com pelo menos seis caracteres e repita em **Confirmar Senha**.
4. Selecione **Criar Conta** uma vez e aguarde o resultado.
5. Se aparecer a orientação para confirmar o cadastro por email, siga-a e depois entre. O ambiente pode permitir entrada imediata; a criação da conta não cria uma fazenda automaticamente.
6. Para entrar, informe **E-mail** e **Senha** e selecione **Entrar**.

Não compartilhe a senha. Se esquecer, use **Esqueci minha senha** na tela de Login e siga a [FAQ de acesso](../support/FAQ_LOGIN.md#esqueci-minha-senha). A solicitação responde de forma neutra; SMTP e URLs de Auth de produção ainda não foram homologados.

## Como criar a primeira fazenda

1. Na tela **Escolha a fazenda**, selecione **Criar nova fazenda**, quando disponível.
2. Preencha **Nome da fazenda**, único campo obrigatório desse formulário.
3. Se forem conhecidos, informe **Codigo**, **Area total (ha)**, **Municipio**, **Estado** e **CEP**. Área informada deve ser maior que zero; não use zero para representar área desconhecida.
4. Em **Perfil produtivo**, informe **Tipo de producao** e **Sistema de manejo** se já definidos. Município e perfil produtivo não precisam ser inventados para criar a propriedade.
5. Selecione **Criar fazenda** e aguarde. Não repita o envio enquanto aparecer **Criando fazenda...**.

As opções de produção são Corte, Leite e Mista. Elas não identificam, por si, cria, recria, engorda ou ciclo completo.

## Como continuar com a fazenda vazia

Após a criação, o aplicativo abre **Implantacao guiada da fazenda**. Essa orientação mostra as etapas e o próximo passo; não cria animais, lotes, pastos ou manejos automaticamente.

A etapa Fazenda considera nome e tipo de produção informados. Município e estado continuam opcionais; a indicação de conclusão não comprova uma revisão presencial ou cadastral. Use **Editar fazenda** para conferir esses dados.

Você pode consultar as telas vazias e os primeiros passos. A tela Animais ainda pode usar uma mensagem de recorte vazio mesmo sem animais cadastrados; isso, sozinho, não significa perda de dados. Para os próximos módulos, consulte os [manuais existentes](../USER_MANUAL_INDEX.md#demais-módulos).

## Como confirmar o resultado

Depois de criar, confira o nome da fazenda no cabeçalho e os dados em **Editar fazenda**. Se houver dúvida após uma falha de conexão, confira a lista de fazendas antes de reenviar a criação. Mensagem de carregamento ou campo preenchido não confirma uma gravação.

## Se ocorrer erro

![Validação de área negativa no cadastro](../../review/evidence/block1/screenshots/j02/area-invalida-apos-correcao.png)

*Exemplo de validação após a correção: uma área negativa é rejeitada antes da criação.*

Revise os campos apontados. Para área inválida, informe um valor positivo ou deixe o campo opcional vazio. Se faltar permissão de criação, solicite orientação ao responsável; não recrie a conta para tentar obter acesso. Em falha persistente, registre tela, horário e mensagem para o [suporte](../support/TROUBLESHOOTING.md).

## Limitações e referência visual

Rascunhos ainda podem ser descartados ao sair, recarregar ou trocar de fazenda. Termine ou anote o preenchimento antes de navegar. Não há garantia geral de confirmação de descarte.

[Referência visual do onboarding](../images/block1/onboarding-desktop.png): captura atual do pacote local em ambiente sintético, sem dados pessoais reais. A criação da conta e sua confirmação por email não têm captura adequada incorporada neste capítulo.
