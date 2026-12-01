# Equipe e convites

Atualizado em: 2026-12-01

**Disponibilidade:** este fluxo foi validado no candidato local de identidade e gestão da equipe, ainda sem integração ou publicação remota. Consulte o [estado do projeto](../../context/PROJECT_STATUS.md#estado-atual).

## Para que serve e onde encontrar

Proprietários e gerentes encontram **Equipe** no menu da aplicação; no celular, procure essa opção em **Mais**. A tela **Pessoas e convites da fazenda** mostra a equipe da fazenda ativa. Confira o nome da propriedade antes de convidar ou alterar alguém. O menu atual não oferece essa entrada ao operador.

## Quem pode usar

| Nome na interface | Papel e limites neste fluxo |
|---|---|
| Owner | Proprietário: convida todos os papéis e administra papéis e vínculos da equipe. Não pode rebaixar nem remover o último proprietário ativo. |
| Manager | Gerente: cria e cancela convites e revoga vínculos somente de Cowboys. Não administra Owner ou Manager nem concede outro papel. |
| Cowboy | Operador: consulta a equipe e os contatos de colegas da mesma fazenda; não administra papéis, vínculos ou convites. |

Todo integrante ativo pode consultar os contatos de colegas ativos da mesma fazenda. Essa visibilidade não se estende a outras fazendas. As opções administrativas também dependem do papel do alvo, da própria identidade e do estado do vínculo.

## Como gerar e compartilhar um convite

1. Abra **Convidar membro**.
2. Informe **Email** do destinatário. Se também informar telefone, o email confirmado continua sendo a identidade usada no aceite.
3. Escolha o papel permitido: **Manager**, **Cowboy** ou **Owner**, quando disponível ao proprietário.
4. Selecione **Gerar convite**.
5. Copie o **Link do convite** e compartilhe-o diretamente com a pessoa correta por um meio de sua escolha.

Gerar o link não envia email, SMS ou mensagem automática. Trate o link como informação privada de acesso e não o publique. Um convite válido ainda exige entrada com a identidade destinatária correta.

Convite somente por telefone exige número correspondente já confirmado na autenticação. O cadastro e o Perfil atuais não oferecem verificação desse telefone. Se não houver essa confirmação, solicite ou gere um convite por email; preencher telefone no Perfil não resolve essa exigência.

## Como aceitar

1. Abra o link compartilhado.
2. Se necessário, entre ou crie sua conta pelo fluxo oferecido. Use o email do convite e confirme-o no Supabase Auth antes de aceitar.
3. Confira fazenda, papel e validade apresentados.
4. Selecione **Aceitar convite** explicitamente. Criar conta ou fazer login não aceita por você.
5. Aguarde a confirmação e confira a fazenda ativa na Home.

O aceite confere a identidade confirmada e se o emissor ainda está autorizado para aquele papel. Se a conta aberta for de outra pessoa, entre com a conta destinatária. Não altere nome ou telefone de contato para tentar comprovar outra identidade.

## Como consultar e cancelar pendentes

Owners veem os convites pendentes da fazenda; Managers veem somente os convites de Cowboy. Cowboys não administram convites. A lista atualiza após criação ou cancelamento, sem exigir recarga de rotina. Abra **Acoes do convite** para copiar o link ou escolher **Cancelar convite**. Manager só pode cancelar convite de Cowboy; após a confirmação, o link deixa de ser válido para ingresso.

Data de expiração passada impede aceite mesmo que o convite ainda apareça como pendente. Erro de carregamento não significa lista vazia: use **Tentar novamente**.

## Como ajustar um papel

Owner pode abrir **Acoes do membro** e **Ajustar papel**, escolher **Novo papel** e selecionar **Salvar alteracao** para um membro ativo permitido. O último Owner ativo não pode ser rebaixado. Manager e Cowboy não alteram papéis. Confira o papel exibido após a atualização; se a ação não aparecer ou for negada, verifique seu papel, o papel da outra pessoa e a fazenda atual.

Não use um novo convite para alterar o papel de alguém que já é membro ativo. Reabrir um convite aceito não restaura um papel anterior. Para retornar após remoção, é necessário um novo convite emitido depois do desligamento. A disponibilidade de remoção na interface é limitada pelo estado do vínculo; este guia não ensina acesso administrativo alternativo.

## Como revogar acesso

Owner pode revogar vínculos de membros permitidos, exceto remover o último Owner ativo. Manager pode revogar somente vínculo de Cowboy. A revogação encerra o acesso à fazenda atual, mas não exclui a conta Supabase Auth nem outros vínculos da pessoa com outras fazendas.

## Erros, confirmação e limitações

Convite expirado, cancelado, recusado ou já utilizado pode apresentar título próprio e não permitir novo aceite. Solicite novo convite quando necessário. Em falha de carregamento, use **Tentar novamente** ou **Entrar para continuar** conforme a tela. Se o problema persistir, informe ao responsável a mensagem, a fazenda e o horário, sem enviar senha ou link de acesso a pessoas não autorizadas.

Ainda podem ser gerados links redundantes para destinatários repetidos. A verificação de identidade e o vínculo ativo continuam sendo conferidos no aceite; isso não equivale a prevenção geral de convites duplicados.

![Lista de equipe com um convite pendente](../../review/evidence/block1/screenshots/j04-correction/equipe-sem-perfil.png)

*Exemplo em ambiente de teste após a correção J04: a lista apresenta membro e convite pendente mesmo sem perfil complementar.*
