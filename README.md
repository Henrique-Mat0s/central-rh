# Central RH

Plataforma de recrutamento que recebe currículos, extrai os dados com IA e ajuda o RH a
triar candidatos por vaga. Os currículos chegam por upload na tela, por uma caixa de e-mail
(IMAP) ou por um grupo de WhatsApp; a IA lê cada arquivo, preenche o perfil do candidato e,
quando o RH pede, dá nota de aderência a uma vaga.

É uma aplicação Node.js (Express) com banco local em arquivo (NeDB) e telas em HTML, CSS e
JavaScript puros. A IA é chamada por uma API compatível com a da OpenAI; o padrão é a Groq.

## Funcionalidades

**Entrada de currículos**

- Upload pela tela: PDF, Word (.doc e .docx) e imagens, até 20 arquivos por vez e 10 MB cada.
- E-mail (IMAP): lê os e-mails não lidos com anexo, aplica um filtro de palavras-chave no
  assunto e no corpo e marca como lido só o que virou currículo. Há também uma revisão sob
  demanda dos últimos 7, 30 ou 90 dias.
- WhatsApp: conecta por QR Code e monitora um único grupo, recolhendo os arquivos enviados.

**Leitura por IA**

- Extrai nome, contato, cidade, cargo pretendido, resumo, anos de experiência, escolaridade,
  setor, idade, habilidades, idiomas, experiências e formações.
- Uma leitura por vez, com intervalo entre elas, nova tentativa quando o provedor devolve
  limite de requisições e um limite diário configurável.
- Se a IA estiver fora do ar ou sem chave, o currículo fica guardado como "Aguardando IA" e
  pode ser reprocessado depois. Arquivo que não tem como ser lido (PDF escaneado, documento
  vazio ou corrompido) é descartado, e o descarte entra num contador com o motivo.
- O mesmo candidato enviado duas vezes fica só com o currículo mais recente.

**Painel e busca**

- Indicadores, gráficos por escolaridade e por setor e filtros por setor, escolaridade,
  cidade, sexo, perfil DISC e faixa etária.
- Busca global em candidatos, vagas e habilidades, com sinônimos editáveis.
- Perfil completo do candidato, com acesso ao arquivo original e mudança de status.

**Vagas e triagem**

- Cadastro de vagas com setor, senioridade, local, descrição e habilidades desejadas.
- Triagem por IA: avalia os candidatos do setor da vaga (os 30 mais recentes) e devolve nota
  de 0 a 100, recomendação (Entrevistar, Talvez ou Descartar), pontos fortes e lacunas.
- Os critérios de triagem, gerais e por setor, são editáveis pela tela, e o prompt base
  fica visível para quem administra.

**Perfil DISC estimado**

- Sob demanda, a IA responde um questionário de 24 grupos com base no currículo e o sistema
  calcula a distribuição dos quatro fatores. É uma hipótese para preparar a entrevista: o
  candidato não respondeu a nenhum teste, e a tela repete esse aviso onde o resultado aparece.

**Administração**

- Acesso por setor (RH e TI), sem cadastro aberto. O TI enxerga a aba de configuração:
  chave e modelo de IA, e-mail, WhatsApp, prompts e sinônimos.
- Tema claro ou escuro, fonte e densidade ajustáveis por navegador.

## Capturas de tela

Imagens feitas com os dados de demonstração (`npm run demo`). Todos os nomes são fictícios.

| Login | Painel |
|---|---|
| ![Tela de login](docs/login.png) | ![Painel com indicadores e gráficos](docs/painel.png) |

| Perfis de candidatos | Vagas e triagem |
|---|---|
| ![Lista de perfis](docs/perfis.png) | ![Vagas e ranking da triagem](docs/vagas-triagem.png) |

![Perfil de um candidato com o DISC estimado](docs/perfil-disc.png)

## Como rodar

Requisito: Node.js 20 ou superior.

```bash
git clone https://github.com/Henrique-Mat0s/central-rh.git
cd central-rh
npm install
cp .env.example .env      # no Windows: copy .env.example .env
npm run demo              # opcional: cria contas e dados fictícios
npm start
```

Abra `http://localhost:4005`. O login é por setor.

- Com `npm run demo`: escolha RH ou TI e use a senha que o script mostrou no console (ou a
  que você pôs em `DEMO_SENHA`). Rode o script com o servidor parado.
- Sem os dados de demonstração: defina `ADMIN_SENHA` (setor TI) e `SENHA_SETORES` (setor RH)
  no `.env`, ou crie uma conta com `node scripts/adicionar-usuario.js "Nome" "RH" "senha"`.

Sem chave de IA o sistema sobe e guarda os currículos enviados como "Aguardando IA". Para a
leitura e a triagem funcionarem, preencha `GROQ_API_KEY` no `.env` ou na aba Configuração.

Outros comandos:

| Comando | O que faz |
|---|---|
| `npm run sandbox` | Sobe a tela real em `http://localhost:4060` com banco em memória, IA simulada e sem login. Serve para conhecer o sistema sem chave e sem gravar no banco. |
| `npm test` | Roda os testes do cálculo do perfil DISC (sem chamar a IA). |
| `npm run demo -- --remover` | Apaga só os dados de demonstração. |
| `iniciar.bat` | Atalho do Windows para `node server.js`. |
| `scripts\windows\instalar-servico.bat` | Instala como serviço do Windows com o NSSM (rodar como administrador). `remover-servico.bat` desfaz. |

## Configuração

Tudo fica no arquivo `.env`, que não vai para o Git. O `.env.example` traz os nomes.

| Variável | Para que serve |
|---|---|
| `PORT` | Porta do servidor (padrão 4005). |
| `HOST` | Interface de escuta. `127.0.0.1` só nesta máquina; `0.0.0.0` (padrão do código) abre para a rede. |
| `LAN_URL` | Endereço mostrado no console ao subir. |
| `SESSION_SECRET` | Segredo dos cookies de sessão. Vazio: o servidor sorteia um a cada início. |
| `ADMIN_SENHA` | Senha do setor TI. Vazia: esse caminho de login fica desligado. |
| `SENHA_SETORES` | Senha compartilhada do setor RH. Vazia: esse caminho de login fica desligado. |
| `DEMO_SENHA` | Senha das contas criadas por `npm run demo`. Vazia: o script sorteia e mostra. |
| `GROQ_API_KEY`, `GROQ_API_KEY_2` | Chaves do provedor de IA. Cada campo aceita várias, separadas por vírgula. |
| `GROQ_KEYS_EXTRACAO`, `GROQ_KEYS_TRIAGEM` | Opcional: chaves separadas para leitura de currículos e para triagem. |
| `GROQ_BASE_URL` | Endereço da API compatível com a da OpenAI. |
| `MODELO_IA` | Modelo usado. Precisa aceitar resposta em JSON. |
| `IA_CRITERIOS` | Critérios gerais de triagem, em uma linha. |
| `LIMITE_CV_DIA` | Máximo de currículos lidos pela IA por dia (padrão 120). |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS` | Caixa IMAP (SSL). O canal só liga com host, usuário e senha. |
| `EMAIL_INTERVALO_MS` | Intervalo entre as checagens da caixa. |
| `EMAIL_FILTRO` | Palavras-chave que o e-mail precisa ter para ser considerado. |
| `WHATSAPP_GRUPO_NOME` | Nome do grupo monitorado. |
| `WHATSAPP_AUTOINICIAR` | `true` conecta ao subir; `false` deixa só pelo botão da tela. Sem a variável, o padrão é `true`. |
| `SANDBOX_PORT` | Porta do sandbox (padrão 4060). |

Os setores usados na classificação e nas vagas são uma lista de exemplo em `config.js`
(`SETORES_CURRICULO`), descrita para a IA em `prompts/setores.txt`. Para adaptar a outra
empresa, altere os dois.

## Estrutura de pastas

```
central-rh/
├── server.js              Ponto de entrada: sessão, páginas, proteção de /uploads, canais
├── config.js              Leitura do .env e listas fixas (setores, status, formatos)
├── database/init.js       Coleções NeDB: usuarios, candidatos, vagas, ranqueamentos
├── routes/
│   ├── auth.js            Login por setor, logout, usuário atual
│   └── recrutamento.js    Painel, candidatos, vagas, triagem, DISC, configuração
├── services/
│   ├── processar.js       Fluxo de entrada: fila de leitura, espera, descarte, duplicatas
│   ├── extrair.js         Texto de PDF/Word e prompt de extração
│   ├── ia.js              Cliente da API de IA, com rodízio entre chaves
│   ├── ranquear.js        Triagem por vaga, em lotes
│   ├── disc.js            Perfil DISC estimado (questionário em disc-itens.json)
│   ├── busca.js           Busca global com sinônimos
│   ├── sexo.js            Sexo declarado no currículo ou estimado pelo primeiro nome
│   ├── limite.js          Limite diário de leituras
│   ├── descartados.js     Contador de currículos descartados
│   ├── configuracao.js    Gravação do .env pela tela do TI
│   ├── ia-config.js       Critérios de triagem gerais e por setor
│   ├── senha.js           Hash de senha (scrypt)
│   └── mime.js            Tipo de arquivo para extensão
├── ingest/
│   ├── email.js           Canal IMAP
│   └── whatsapp-baileys.js  Canal WhatsApp
├── prompts/               Textos lidos a cada chamada (setores e ajustes do DISC)
├── public/                login.html, recrutamento.html e css/
├── scripts/               Dados de demonstração, sandbox, criação de usuário, testes
└── docs/                  Capturas de tela
```

Pastas criadas ao rodar e ignoradas pelo Git: `database/*.db` (bancos), `public/uploads/`
(currículos recebidos) e `data/` (sessão do WhatsApp, contadores, prompts e sinônimos
editados pela tela).

## Privacidade e LGPD

Currículo é dado pessoal. O que o código faz a respeito:

- A pasta `public/uploads/` não é servida ao público: sem sessão de RH ou TI o servidor
  responde 403, e a tela abre o arquivo por uma rota autenticada.
- Bancos, currículos, sessão do WhatsApp e `.env` ficam fora do repositório (`.gitignore`).
- Excluir um candidato apaga o registro, as notas de triagem e o arquivo em disco.
- Senhas de usuário são guardadas com scrypt e sal por conta. A chave de IA e a senha do
  e-mail não são devolvidas ao navegador depois de salvas.
- Os dados de demonstração e do sandbox são inventados.

O que quem for usar precisa saber:

- **Os currículos saem da sua máquina.** Para extrair os dados, o texto do currículo (até
  9.000 caracteres) é enviado ao provedor de IA configurado. Na triagem vão nome, cidade,
  cargo, experiências, formações e habilidades de cada candidato; na estimativa DISC, o
  texto do currículo de novo. Antes de usar com dados reais, confira os termos do provedor
  e se esse envio tem base legal na sua situação.
- O sistema não tem prazo de retenção nem apagamento automático por tempo, não registra
  consentimento e não mantém trilha de auditoria de quem viu cada currículo.
- O contador de descartes guarda o remetente (e-mail ou contato do WhatsApp) dos últimos 30
  arquivos descartados, para o RH poder pedir o envio de novo.
- Há filtros por sexo e por faixa etária, e o sexo pode ser estimado pelo primeiro nome
  quando o currículo não declara. A estimativa erra e a tela a marca como estimada. Usar
  esses filtros para decidir contratação pode ser discriminatório; a responsabilidade pelo
  uso é de quem opera o sistema.
- Nota de triagem e perfil DISC são sugestões de um modelo de linguagem, que erra. A decisão
  sobre o candidato deve ser de uma pessoa.

## Limites conhecidos

- **Imagens não são lidas.** O upload aceita foto de currículo, mas o provedor padrão não
  tem modelo de visão: a imagem é recusada na leitura e descartada. PDF escaneado, sem
  texto selecionável, tem o mesmo destino.
- **O descarte é definitivo.** Arquivo que a IA não consegue ler é apagado do disco; fica
  só a contagem e o motivo.
- **Duplicatas são decididas pelo nome.** Dois candidatos com o mesmo nome completo são
  tratados como a mesma pessoa e o registro mais antigo é apagado.
- A triagem considera no máximo os 30 candidatos mais recentes do setor da vaga e roda uma
  por vez. O andamento fica só na memória do servidor.
- Banco em arquivo, para uma única instância. Os scripts que gravam no banco
  (`npm run demo`, `adicionar-usuario.js`) devem rodar com o servidor parado.
- Sessões ficam na memória do processo (padrão do `express-session`): caem a cada reinício
  e não servem para mais de uma instância.
- Não há HTTPS próprio, limite de tentativas de login nem proteção contra CSRF. O sistema
  foi pensado para rede interna; não o exponha à internet como está.
- O canal de WhatsApp usa a biblioteca Baileys, que não é a API oficial. Pode parar de
  funcionar quando o WhatsApp muda e o número usado pode ser bloqueado.
- `npm audit` aponta vulnerabilidades conhecidas em dependências (entre elas o `multer` 1.x).
  Atualizar exige testar o upload e os canais de novo.
- Os modelos oferecidos na tela de configuração são uma lista fixa no HTML, e os setores
  são fixos em `config.js`.
- Salvar pela aba Configuração regrava o `.env` e remove os comentários do arquivo.
- Os testes automáticos cobrem só o cálculo do perfil DISC.
- A tela bloqueia o zoom do navegador; o tamanho da fonte é ajustado na aba Configuração.
