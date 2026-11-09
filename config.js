// Configuração central. Tudo o que é segredo ou depende do ambiente vem do .env
// (veja .env.example). Nenhuma senha ou chave tem valor padrão no código.
require('dotenv').config();
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '4005', 10) || 4005;

// Sem SESSION_SECRET no .env, gera um segredo aleatório a cada início. O sistema sobe,
// mas as sessões abertas caem quando o servidor reinicia (server.js avisa no console).
const SESSION_SECRET_GERADO = !process.env.SESSION_SECRET;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

module.exports = {
  PORT,
  SESSION_SECRET,
  SESSION_SECRET_GERADO,

  // ===== IA e canais de entrada =====
  // Provedor compatível com a API da OpenAI (o padrão é a Groq). Chave e modelo podem
  // ser trocados pelo TI na aba Configuração. Cada slot aceita várias chaves separadas
  // por vírgula, uma por conta: o limite de uso do provedor é por conta.
  GROQ: {
    API_KEY: process.env.GROQ_API_KEY || '',
    API_KEY_2: process.env.GROQ_API_KEY_2 || '',
    // Divisão de chaves por propósito:
    //   EXTRACAO = leitura dos currículos que chegam pelos canais; TRIAGEM = ranqueamento por vaga.
    // Vazias = usa a cadeia combinada (API_KEY_2 + API_KEY).
    KEYS_EXTRACAO: process.env.GROQ_KEYS_EXTRACAO || '',
    KEYS_TRIAGEM: process.env.GROQ_KEYS_TRIAGEM || '',
    BASE_URL: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    // O modelo precisa aceitar response_format json_object. Os provedores aposentam
    // modelos com frequência: confira a lista do provedor antes de trocar.
    MODELO: process.env.MODELO_IA || 'openai/gpt-oss-120b'
  },
  // Critérios extras de triagem (editáveis pela tela do TI): entram no prompt do ranqueador.
  IA_CRITERIOS: process.env.IA_CRITERIOS || '',
  EMAIL: {
    HABILITADO: !!(process.env.EMAIL_HOST && process.env.EMAIL_USER && process.env.EMAIL_PASS),
    // IMAP com SSL na porta 993. O canal só liga com host, usuário e senha no .env.
    HOST: process.env.EMAIL_HOST || 'outlook.office365.com',
    PORT_IMAP: parseInt(process.env.EMAIL_PORT || '993', 10),
    USER: process.env.EMAIL_USER || '',
    PASS: process.env.EMAIL_PASS || '',
    INTERVALO_MS: parseInt(process.env.EMAIL_INTERVALO_MS || '120000', 10),
    // Palavras-chave (separadas por vírgula) que o ASSUNTO ou o corpo precisam ter para o
    // e-mail ser considerado. Vazio = considera qualquer e-mail não lido com anexo aceito.
    FILTRO: process.env.EMAIL_FILTRO || 'currículo, curriculo, cv, vaga, candidatura, oportunidade'
  },
  WHATSAPP: {
    // Canal via Baileys (QR Code, como o WhatsApp Web). Monitora somente o grupo abaixo.
    GRUPO_NOME: process.env.WHATSAPP_GRUPO_NOME || 'Currículos',
    // Iniciar o socket automaticamente ao subir o servidor (senão, só pela tela do TI).
    AUTOINICIAR: process.env.WHATSAPP_AUTOINICIAR !== 'false'
  },
  // PDF, Word (.docx e .doc) e imagens (JPG/PNG/WEBP).
  MIMES_ACEITOS: /^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|image\/(jpeg|png|webp))$/,
  TAMANHO_MAX: 10 * 1024 * 1024,
  RECOMENDACOES: ['Entrevistar', 'Talvez', 'Descartar'],
  STATUS_VAGA: ['Aberta', 'Pausada', 'Encerrada'],
  STATUS_CANDIDATO: ['Novo', 'Triado', 'Entrevistar', 'Descartado', 'Contratado'],
  // Setores que enxergam o módulo de recrutamento.
  SETORES_RECRUTAMENTO: ['RH', 'TI'],
  // Níveis de escolaridade (ordem crescente: usada no painel e na extração).
  ESCOLARIDADES: ['Fundamental', 'Médio', 'Técnico', 'Superior', 'Pós-graduação'],
  // Áreas de exemplo de uma empresa fictícia: classificação do candidato, setor das vagas,
  // filtros do painel e critérios de IA por setor. Ao trocar esta lista, ajuste também
  // prompts/setores.txt, que descreve cada área para a IA.
  SETORES_CURRICULO: ['Comercial', 'RH', 'Produção', 'Logística', 'Direção', 'Financeiro'],
  // Senhas de acesso vindas do .env. Vazias = aquele caminho de login fica desligado
  // (routes/auth.js nunca aceita senha vazia) e só entram contas criadas com
  // scripts/adicionar-usuario.js ou scripts/dados-demo.js.
  ADMIN: {
    senha: process.env.ADMIN_SENHA || ''
  },
  SENHA_SETORES: process.env.SENHA_SETORES || '',
  // Endereço mostrado no console ao subir (útil quando o acesso é por outra máquina da rede).
  LAN_URL: process.env.LAN_URL || `http://localhost:${PORT}`,
  // Setores que aparecem na tela de login.
  SETORES: ['RH', 'TI']
};
