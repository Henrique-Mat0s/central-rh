const express = require('express');
const session = require('express-session');
const path = require('path');
const config = require('./config');
const { usuarios } = require('./database/init');
const { processarCurriculo, limparNaoProcessados } = require('./services/processar');

const app = express();

app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, defaultCharset: 'utf-8' }));

app.use(session({
  secret: config.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 8 * 60 * 60 * 1000 }
}));

// Currículos são dados pessoais (LGPD): a pasta uploads/ NÃO é pública.
// A tela usa a rota autenticada GET /recrutamento/candidatos/:id/arquivo.
app.use('/uploads', (req, res, next) => {
  const u = req.session.usuario;
  if (u && config.SETORES_RECRUTAMENTO.includes(u.setor)) return next();
  res.status(403).json({ erro: 'Acesso restrito ao RH e à TI.' });
});
app.use(express.static(path.join(__dirname, 'public')));

app.use('/auth', require('./routes/auth'));

app.get('/login', (req, res) => {
  if (req.session.usuario) return res.redirect('/recrutamento');
  res.sendFile(path.join(__dirname, 'public/login.html'));
});

// Página do módulo (RH e TI; TI enxerga também a aba Configuração).
app.get('/recrutamento', (req, res) => {
  if (!req.session.usuario) return res.redirect('/login');
  if (config.SETORES_RECRUTAMENTO.includes(req.session.usuario.setor)) return res.sendFile(path.join(__dirname, 'public/recrutamento.html'));
  res.redirect('/login');
});
app.use('/recrutamento', require('./routes/recrutamento'));

// A raiz é o próprio módulo.
app.get('/', (req, res) => res.redirect('/recrutamento'));

// Erros que escapam das rotas (ex.: upload de tipo não aceito ou acima do tamanho) saem
// como JSON curto, que é o que a tela espera. Sem isto o Express devolve a página padrão
// de erro, com a pilha de chamadas e os caminhos de pasta do servidor.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const noUpload = req.path === '/recrutamento/candidatos/upload';
  const status = err.status || err.statusCode || (noUpload ? 400 : 500);
  if (status >= 500) {
    console.error('[erro]', req.method, req.path, '-', err.message);
    return res.status(status).json({ erro: 'Erro interno.' });
  }
  const mensagem = err.code === 'LIMIT_FILE_SIZE'
    ? `Arquivo acima do limite de ${Math.round(config.TAMANHO_MAX / (1024 * 1024))} MB.`
    : (err.message || 'Requisição inválida.');
  res.status(status).json({ erro: mensagem });
});

// Avisos de configuração que faltou no .env. Nada aqui cai num valor fixo: o que não foi
// configurado fica desligado e o console diz o que fazer.
function avisarConfiguracao() {
  if (config.SESSION_SECRET_GERADO) {
    console.log('AVISO: SESSION_SECRET não definido no .env. Foi gerado um segredo aleatório para esta execução;');
    console.log('       as sessões abertas caem a cada reinício. Defina SESSION_SECRET para mantê-las.');
  }
  usuarios.count({}, (err, contas) => {
    if (config.ADMIN.senha || config.SENHA_SETORES || contas) return;
    console.log('AVISO: nenhum acesso configurado. Ninguém consegue entrar até você definir ADMIN_SENHA e');
    console.log('       SENHA_SETORES no .env, criar uma conta com scripts/adicionar-usuario.js ou rodar "npm run demo".');
  });
}

const host = process.env.HOST || '0.0.0.0';
const server = app.listen(config.PORT, host, () => {
  console.log(`Central RH rodando em http://${host}:${config.PORT}`);
  console.log(`Acesso: ${config.LAN_URL}/recrutamento`);
  avisarConfiguracao();
  if (!config.GROQ.API_KEY && !config.GROQ.API_KEY_2 && !config.GROQ.KEYS_EXTRACAO && !config.GROQ.KEYS_TRIAGEM) {
    console.log('AVISO: nenhuma chave de IA definida. Extração e triagem ficam indisponíveis até configurar (aba Configuração do TI ou .env).');
    console.log('       Os currículos que chegarem ficam GUARDADOS como "Aguardando IA" (nada é apagado) e podem ser reprocessados depois.');
  } else {
    console.log(`[ia] extração: ${(config.GROQ.KEYS_EXTRACAO||'').split(',').filter(Boolean).length || '—'} chave(s) · triagem: ${(config.GROQ.KEYS_TRIAGEM||'').split(',').filter(Boolean).length || '—'} chave(s)`);
  }
  // Currículos que a IA não conseguiu ler não ficam no banco: apaga registro + arquivo
  // e soma no contador de descartados (barra "Taxa de análise da IA").
  limparNaoProcessados().catch(e => console.error('[descarte] limpeza inicial falhou:', e.message));
  require('./ingest/email').iniciar(processarCurriculo);
  if (config.WHATSAPP.AUTOINICIAR) {
    require('./ingest/whatsapp-baileys').iniciar(processarCurriculo);
    console.log(`[whatsapp] Baileys iniciando — escaneie o QR Code na aba Configuração (monitora o grupo "${config.WHATSAPP.GRUPO_NOME}").`);
  } else {
    console.log('[whatsapp] canal em espera — clique em "Conectar WhatsApp" na aba Configuração.');
  }
});
