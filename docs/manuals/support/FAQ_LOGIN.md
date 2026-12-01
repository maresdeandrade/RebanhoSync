# FAQ — Login e acesso

Atualizado em: 2026-12-01

As orientações de identidade, equipe e recuperação descrevem o candidato validado localmente, ainda sem integração ou publicação remota. Consulte a [disponibilidade](../../context/PROJECT_STATUS.md#estado-atual) e o [índice do guia](../USER_MANUAL_INDEX.md).

## Não consigo entrar. O que verificar?

Confira email, senha, conexão e a mensagem da tela. Use **Entrar** e aguarde; falha de rede não comprova senha incorreta. A mensagem de credencial rejeitada não deve revelar qual parte da credencial está errada.

Ter vínculo com fazenda é necessário para acessá-la, mas não para criar uma conta ou autenticar. Uma pessoa sem fazenda pode chegar à seleção vazia e receber orientação de criação ou convite.

## Como crio minha conta?

Na tela de entrada, abra **Cadastre-se aqui**. Siga o [primeiro acesso](../screens/PRIMEIRO_ACESSO.md). A conta não cria fazenda nem aceita convite automaticamente. Se foi orientado a confirmar o email, conclua essa etapa antes de usar um convite destinado àquele endereço.

## Esqueci minha senha

Na tela de Login, selecione **Esqueci minha senha**, informe o e-mail e solicite as instruções. A resposta é neutra e não revela se há uma conta associada. Se o endereço corresponder a uma conta, abra o link recebido e defina uma nova senha na rota de redefinição.

O link precisa ser válido e ainda não utilizado. Links inválidos, expirados ou reutilizados são rejeitados; solicite outro pela tela de Login. Se houver falha de rede, tente novamente mais tarde. Não compartilhe o link, tokens ou senha.

A validação local usou Supabase Auth e Mailpit. O cliente temporário de recuperação é isolado da sessão operacional; o E2E local também preservou sessão A, identidade offline, IndexedDB e operações pendentes ao recuperar a senha de B. Isso não homologa o SMTP nem as URLs de Auth de produção, nem garante a entrega do e-mail em produção.

## Consigo fazer um novo login sem internet?

Novo login exige comunicação com o serviço. Uma sessão previamente mantida pode permitir os fluxos locais que a aplicação suporta; isso não é garantia de autenticação offline para qualquer conta ou dispositivo.

## Minha sessão expirou. Perdi os dados?

Expiração de sessão, por si, não significa perda de alterações locais. Entre novamente com a mesma conta para os fluxos que exigem acesso remoto e confira as pendências. Não limpe os dados locais. No E2E local de recuperação de senha, identidade offline, IndexedDB e fila pendente foram preservados; esse resultado não substitui a conferência das pendências do seu dispositivo. Confira um registro crítico antes de tentar registrá-lo outra vez.

## Entrei, mas a fazenda não aparece

Confira a conta, a conexão e se o convite foi aceito. O vínculo pode estar ausente ou ter sido removido. Peça ao proprietário que confira seu acesso. Trate erro de carregamento antes de concluir que não existem fazendas.

## Posso ter papéis diferentes em cada propriedade?

Sim. O papel é da relação com aquela fazenda. Proprietário em uma não é proprietário de todas. Use **Trocar fazenda** e confira o cabeçalho, seguindo o [guia de Fazendas](../screens/FAZENDAS.md).

## Recebi um convite, mas não consigo aceitar

Confira validade, fazenda e conta usada. Convite por email exige o endereço destinatário confirmado. Telefone informado no Perfil não verifica identidade. Para convite somente por telefone, se não houver número confirmado na autenticação, solicite alternativa por email.

Convite cancelado, expirado ou já utilizado não deve ser tratado como novo ingresso. Após remoção do vínculo, solicite novo convite emitido depois do desligamento. Veja [Equipe e convites](../screens/EQUIPE_CONVITES.md).

## Gerar convite envia uma mensagem?

Não. **Gerar convite** produz um link para compartilhamento. O responsável precisa copiá-lo e enviá-lo à pessoa correta por um meio de sua escolha. Não há envio automático de email/SMS nessa ação.

## A tela informa falta de permissão

Confira a fazenda e peça ao proprietário que confira seu papel. Gerente não administra proprietário nem muda opções exclusivas de Owner. Operador não recebe escrita administrativa ou financeira apenas por conseguir consultar uma tela.

## Nome ou telefone do Perfil mudam minha conta de entrada?

Não. São dados complementares de contato/apresentação. O email de entrada é mostrado sem edição nesse fluxo; mudar telefone no Perfil não confirma o número nem permite aceitar convite de outra pessoa.

## Quando acionar suporte?

Se a falha persistir com conexão, o acesso esperado não aparecer, houver conta/fazenda incorreta ou expiração repetida, informe mensagem, tela e horário. Não envie senha, tokens ou links de convite a pessoas não autorizadas. Siga a [solução de problemas](./TROUBLESHOOTING.md).
