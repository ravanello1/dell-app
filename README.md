# Dell App

Sistema de gestão do Dell Beauty Studio, um studio de beleza em Curitiba. Reúne
agenda, fichas de clientes, anamnese, estoque e campanhas num só lugar. É um
PWA: abre no navegador e instala como aplicativo no celular e no computador,
sem loja de apps.

Este README explica como o sistema foi desenhado e por quê. Para rodar, testar
e publicar, veja [docs/OPERACAO.md](docs/OPERACAO.md). Os bancos e os comandos
de cada ambiente estão em [docs/banco-de-dados.md](docs/banco-de-dados.md).

## O problema e as restrições

O studio é pequeno: uma profissional principal, às vezes uma recepção, e
atendimentos de 30 minutos a 2h30. Quem usa o app está de pé, com o celular numa
mão, entre um atendimento e outro. Isso definiu quase tudo:

- O celular vem primeiro. Alvos de toque grandes, seletores nativos e uma agenda
  em lista no celular, que vira grade no computador.
- O app guarda dados pessoais e anotações de saúde de clientes, então a LGPD
  entra no desenho desde o início, não como ajuste no fim.
- O orçamento é de um pequeno negócio. A hospedagem precisa ser barata e
  exigir pouca manutenção.
- Quem mantém é uma pessoa só. O código precisa ter fronteiras claras para que
  uma mudança não se espalhe pelo projeto inteiro.

## Visão geral da arquitetura

É um monolito modular em Next.js 16: um projeto e um deploy, com fronteiras
internas de verdade. O front-end consome uma API REST versionada do próprio app,
e o banco é SQLite hospedado no Turso.

```mermaid
flowchart LR
  C[Celular ou computador<br/>PWA] -->|HTTPS| P[proxy.ts<br/>exige sessão]
  P --> A[app/<br/>telas e rotas]
  A --> R[api/v1<br/>defineRoute]
  R --> S[services<br/>regras do negócio]
  S --> Rep[repositories<br/>único acesso ao banco]
  Rep --> DB[(libSQL<br/>Turso)]
  F[Cliente do studio] -->|link com token| N[Anamnese pública]
  N --> S
  S -.push.-> C
```

O código é organizado por módulo, não por tipo de arquivo:

```
src/
├─ app/       telas e rotas, só compõem
├─ modules/   agenda · clients · anamnese · inventory · marketing · notifications · auth
│  └─ <módulo>/  schema · dto · repository · service · components
├─ core/      infraestrutura compartilhada: banco, API, sessão, datas
└─ ui/        design system
```

Três regras sustentam essa divisão:

1. As telas chamam services, nunca repositories. O ESLint bloqueia a importação.
2. Um módulo não lê as tabelas de outro. Quando precisa de um dado alheio, chama
   o service público dele. O painel "Hoje" e o marketing costuram agenda e
   clientes assim, sem que um módulo conheça o outro.
3. Só o repository escreve SQL.

O ganho é poder extrair um módulo ou trocar o banco mexendo em uma camada só. O
custo é mais arquivos por funcionalidade do que um projeto organizado por pasta
de tela.

## Decisões e seus custos

### SQLite no Turso, com a Vercel na mesma região

Em desenvolvimento o banco é um arquivo local. Em produção é o mesmo SQLite,
servido pelo Turso por HTTP, porque o disco da Vercel é apagado a cada execução.
Nenhuma consulta muda entre os dois ambientes.

O Turso não tem datacenter na América do Sul. Em vez de aceitar várias viagens
Brasil e Estados Unidos por página, as funções da Vercel foram fixadas em
Washington (`iad1`), ao lado do banco. O usuário paga uma travessia só, e as
consultas do servidor levam poucos milissegundos.

O custo é que o SQLite tem limites para alterar tabelas com histórico. Por isso
as tabelas dos próximos módulos (financeiro, mapping de cílios, agendamento
online) foram criadas vazias já na primeira migração: acrescentar uma chave
estrangeira depois obrigaria a recriar a tabela inteira.

### Autenticação própria em vez de biblioteca

A sessão é um JWT assinado com `jose` num cookie, e a senha usa bcrypt. O studio
tem um único jeito de entrar, e-mail e senha, sem OAuth e sem vinculação de
contas. Toda a superfície cabe em um arquivo, o que vale mais do que depender de
um pacote de autenticação ainda em beta.

O cookie prova só quem é a pessoa. O papel é lido do banco a cada requisição,
então desativar alguém ou mudar seu papel vale na hora, sem esperar o token
expirar.

Toda rota passa por três camadas de proteção: o `proxy.ts`, o layout das telas
e o wrapper das rotas de API. A proteção contra CSRF combina o cookie
`SameSite=Lax` com a checagem de origem em cada escrita.

O custo é que recuperação de senha e login social, se um dia forem necessários,
terão de ser construídos à mão.

### Uma API REST com um único wrapper

Toda rota da API é declarada por `defineRoute`, que resolve sessão, papel,
validação com Zod, checagem de origem e tradução de erros do domínio para HTTP.
O service só lança erros como `ConflictError` ou `NotFoundError`, e o wrapper
decide a resposta.

Assim nenhuma rota esquece de checar permissão. O custo é mais código do que
usar Server Actions direto da tela. Em troca, a API fica versionada em `/api/v1`
e pronta para um agendamento online público no futuro.

### Conflito de horário checado no service

Uma profissional não pode ter dois atendimentos ao mesmo tempo. A checagem fica
no service, e não num índice único do banco, por dois motivos: a colisão é de
intervalo, não de valor, e a mensagem precisa dizer com quem o horário bate
("Ana já tem Maria das 14h às 15h") para a recepção resolver na hora.
Cancelamentos e faltas liberam o horário.

O custo está descrito em "Limites conhecidos": a checagem e a gravação ainda
não acontecem na mesma transação.

### O razão de estoque é a verdade

O saldo de cada produto é um cache. A fonte da verdade é a soma dos movimentos
de entrada, saída, perda e ajuste. As duas escritas acontecem na mesma
transação, com controle otimista: a atualização só passa se o saldo no banco
ainda for o que foi lido, senão tenta de novo a partir do valor novo. Uma saída
nunca deixa o saldo negativo, porque isso quase sempre indica cadastro
desatualizado, e o caminho certo é registrar uma contagem de inventário.

O ganho é auditoria completa e um saldo que sempre pode ser refeito. O custo é
uma tabela que só cresce.

### Datas em UTC, exibidas em São Paulo

Todo instante é gravado em UTC e mostrado em `America/Sao_Paulo`. A Vercel roda
em UTC: se a agenda usasse o relógio do servidor, entre 21h e meia-noite o app
mostraria o dia seguinte. Toda a conversão mora em `core/utils/date.ts`, e
datas sem hora, como nascimento, são texto `YYYY-MM-DD`.

### Dinheiro em centavos inteiros

Preços e custos são inteiros em centavos. A conversão para reais só acontece na
borda, ao mostrar ou ao ler um formulário.

### Agenda feita à mão

A grade da agenda não usa biblioteca. As opções populares foram pensadas para
mouse (arrastar, redimensionar, tooltip no hover) e ficam ruins no celular. O
custo é manter o próprio componente de calendário.

### Service worker escrito à mão

O PWA não usa gerador de precache. O worker guarda em cache só arquivos com hash
no nome, a marca e a página offline, e por isso nunca fica preso numa versão
antiga depois de um deploy.

Páginas autenticadas e respostas da API nunca ficam no aparelho. Foi uma escolha
de privacidade: um celular emprestado ou perdido não pode mostrar fichas de
clientes nem anotações de saúde. O custo é que, sem sinal, o app abre a página
offline e não a agenda do dia.

### Anamnese por link

A cliente preenche a ficha de anamnese pelo próprio celular, num link enviado
pelo studio. O token tem 256 bits, vale 7 dias, e o banco guarda só o hash: um
vazamento do banco não entrega nenhum link utilizável. Ele é derivado da ficha
com o `AUTH_SECRET`, então reenviar pelo WhatsApp repete o mesmo link em vez de
matar o que a cliente já recebeu. Quando a ficha é enviada, a proprietária e a
profissional recebem uma notificação push.

Nenhuma pergunta vem respondida: sem resposta não é "não", e o servidor recusa a
assinatura enquanto faltar alguma. O que a cliente vai respondendo fica guardado
só no aparelho dela, até enviar.

A ficha começa como rascunho e só vale depois das duas assinaturas, da cliente e
da profissional que atendeu. Depois que a cliente assina pelo link, ninguém edita
as respostas dela; para corrigir, a ficha é reaberta e ela assina de novo.
Assinada pelas duas, fica congelada: não pode ser editada, assinada de novo nem
descartada. A recepção não gera links nem vê fichas, porque são dados clínicos.

### Marketing sem disparo automático

O módulo de marketing monta grupos (aniversariantes, clientes sumidas há N dias)
e promoções, mas não envia nada sozinho. O envio é um link de WhatsApp aberto
na tela, uma cliente por vez. Integrar a API oficial do WhatsApp custaria
dinheiro e aprovação, e o volume do studio não justifica.

## LGPD e papéis

| Papel | O que acessa |
|---|---|
| Proprietária | Tudo: custos, procedimentos, usuários e exclusão definitiva |
| Profissional | Agenda e fichas, incluindo anotações de saúde. Sem custos |
| Recepção | Agenda e cadastro. Sem custos e sem anotações de saúde |

O cadastro registra o consentimento com data. A cliente pode pedir seus dados,
exportados em JSON, ou a exclusão definitiva, que só a proprietária executa.
Arquivar é diferente de excluir: preserva o histórico do studio.

## Como a qualidade é garantida

- `npm run check` roda tipos, lint e testes de uma vez.
- As regras de negócio que dependem de estado (conflito de agenda, razão de
  estoque, ficha única por telefone, assinatura da anamnese, papéis) são testadas contra um SQLite de verdade.
  Um dublê não provaria nada, porque essas regras dependem do que já está
  gravado.
- Bugs corrigidos ganham teste de regressão. Um exemplo: um PATCH parcial que
  apagava campos não enviados, causado pela ordem dos modificadores do Zod.
- O Playwright percorre o fluxo do studio em desktop e em celular.

## Limites conhecidos

- A checagem de conflito da agenda acontece antes da gravação, fora da mesma
  transação. Duas pessoas salvando o mesmo horário no mesmo instante poderiam
  passar. Com uma profissional principal o risco é baixo; se o studio crescer,
  a checagem deve entrar numa transação de escrita junto com o insert.
- Sem sinal, a agenda não abre (ver "Service worker escrito à mão").
- Não há recuperação de senha pela tela. A troca é feita por script.
- As tabelas dos próximos módulos existem, mas ainda não têm telas.

## Stack

Next.js 16 (App Router), React 19, TypeScript strict, Tailwind v4, Drizzle ORM,
libSQL no Turso, Zod, TanStack Query, jose, bcrypt, Web Push, Vitest,
Playwright e Vercel.
