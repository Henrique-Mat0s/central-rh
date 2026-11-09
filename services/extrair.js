const fs = require('fs');
const path = require('path');
const pdfParse = require('pdf-parse/lib/pdf-parse.js');
const mammoth = require('mammoth');
let WordExtractor; try { WordExtractor = require('word-extractor'); } catch (_) { /* .doc antigo indisponível */ }
const { completar, parseJSON, temVisao } = require('./ia');
const config = require('../config');

const MIMES_WORD = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/msword' // .doc
]);

function ehWord(mimetype, caminho) {
  const ext = path.extname(caminho || '').toLowerCase();
  return MIMES_WORD.has(mimetype) || ext === '.docx' || ext === '.doc';
}

async function textoDeWord(caminho) {
  const ext = path.extname(caminho).toLowerCase();
  if (ext === '.doc') {
    if (!WordExtractor) throw new Error('Word .doc antigo requer a lib word-extractor (rode npm install) ou salve como .docx/PDF.');
    const doc = await new WordExtractor().extract(caminho);
    return (doc.getBody() || '').trim();
  }
  // .docx (ou mime docx sem extensão)
  const { value } = await mammoth.extractRawText({ path: caminho });
  return (value || '').trim();
}

const TEMPLATE = {
  nome: '', email: '', telefone: '', cidade: '', cargo_pretendido: '',
  resumo: '', anos_experiencia: 0, pretensao_salarial: '',
  escolaridade: '', setor: '', idade: 0, sexo: '',
  habilidades: [], idiomas: [],
  experiencias: [{ empresa: '', cargo: '', periodo: '', descricao: '' }],
  formacoes: [{ instituicao: '', curso: '', nivel: '', conclusao: '' }]
};

const INSTRUCOES =
  'Você extrai dados de currículos para o setor de RH de uma empresa. ' +
  'Responda APENAS com um objeto JSON válido, sem texto fora do JSON, exatamente com estas chaves:\n' +
  JSON.stringify(TEMPLATE) + '\n' +
  'Regras: use só o que está no currículo, não invente. Campo de texto ausente = "", ' +
  'lista ausente = [], número ausente = 0. anos_experiencia é inteiro. ' +
  'Normalize e-mail. ' +
  'telefone: retorne com o código do país do Brasil. Se o número NÃO começar com +55, ' +
  'adicione +55 no início (ex.: "(11) 98765-4321" vira "+5511987654321"). ' +
  'Se já tiver o +55, mantenha. Se não houver telefone, use "". ' +
  'O resumo deve ser neutro e factual (1-2 frases). ' +
  'escolaridade = o MAIOR nível concluído ou em curso, exatamente um de: ' + JSON.stringify(config.ESCOLARIDADES) + ' (ou "" se não der para saber). ' +
  'setor = o setor da empresa que melhor casa com o perfil/objetivo do candidato, exatamente um de: ' + JSON.stringify(config.SETORES_CURRICULO) + ' (escolha o mais próximo; se nenhum se aplicar, use ""). ' +
  `idade = idade atual em anos (inteiro; se o currículo traz data de nascimento, calcule — hoje é ${new Date().toLocaleDateString('pt-BR')}; se traz a idade, use-a; senão 0). ` +
  'sexo = "F" ou "M", SOMENTE quando o próprio currículo declara (campo "sexo"/"gênero") ' +
  'ou usa concordância inequívoca sobre a pessoa ("formada", "solteiro", "engenheira"). ' +
  'NÃO deduza a partir do nome nem de foto: na dúvida use "".';

// Economia de tokens: currículo raramente precisa de mais que isso para a extração —
// o excedente (portfólios, anexos de certificado em texto) só gasta o limite do provedor.
const LIMITE_TEXTO = 9000;
function enxugar(texto) {
  const t = (texto || '').trim();
  return t.length > LIMITE_TEXTO ? t.slice(0, LIMITE_TEXTO) + '\n[texto truncado por tamanho]' : t;
}

// Texto puro do currículo (PDF ou Word). Devolve '' quando o arquivo é imagem — aí não há
// texto para ler e quem chama decide o que fazer.
// Exportado porque o services/disc.js precisa do currículo CRU: os campos extraídos
// perdem a forma como a pessoa escreve sobre si, que é justamente parte do indício de
// perfil comportamental.
async function textoDoCurriculo(caminho, mimetype) {
  if (mimetype === 'application/pdf') {
    const buffer = fs.readFileSync(caminho);
    const dados = await pdfParse(buffer);
    const texto = (dados.text || '').trim();
    if (!texto) {
      throw new Error('PDF sem texto selecionável (provavelmente escaneado). Peça o CV em texto ou como foto/imagem.');
    }
    return texto;
  }
  if (ehWord(mimetype, caminho)) {
    const texto = await textoDeWord(caminho);
    if (!texto) {
      throw new Error('Documento Word sem texto extraível. Verifique o arquivo ou envie como PDF/foto.');
    }
    return texto;
  }
  return '';
}

async function montarConteudo(caminho, mimetype) {
  const texto = await textoDoCurriculo(caminho, mimetype);
  if (texto) {
    const fonte = mimetype === 'application/pdf' ? 'PDF' : 'Word';
    return [{ type: 'text', text: `Currículo (texto extraído do ${fonte}):\n\n` + enxugar(texto) }];
  }
  const b64 = fs.readFileSync(caminho).toString('base64');
  // A cadeia de IA configurada é texto puro (PDF/Word): nenhum provedor tem visão. Rejeita
  // a foto já na origem com mensagem clara, em vez de mandar imagem para modelo de texto
  // (erro 400 confuso).
  if (!temVisao('extracao')) {
    throw new Error('A IA configurada não lê imagens — envie o currículo em PDF ou Word.');
  }
  return [
    { type: 'text', text: 'Currículo em imagem. Extraia os dados em JSON.' },
    { type: 'image_url', image_url: { url: `data:${mimetype};base64,${b64}` } }
  ];
}

// Regras de classificação por setor: arquivo editável pelo TI.
// Lido a CADA extração — alterar o txt muda o comportamento sem reiniciar.
const PROMPT_SETORES = path.join(__dirname, '..', 'prompts', 'setores.txt');
function regrasSetores() {
  try { return fs.readFileSync(PROMPT_SETORES, 'utf8').trim(); } catch (_) { return ''; }
}

// Rede de segurança: CVs vêm com o telefone sem o DDI (+55), o que invalida o WhatsApp.
// Garante o formato internacional do Brasil mesmo quando a IA esquece de normalizar.
function normalizarTelefone(bruto) {
  if (!bruto) return '';
  const original = String(bruto).trim();
  const tinhaMais = original.startsWith('+');
  const d = original.replace(/\D/g, ''); // só dígitos
  if (!d) return '';
  // Já veio com "+": o número já declarou o DDI (Brasil ou estrangeiro). Só formata.
  if (tinhaMais) return '+' + d;
  // Sem "+": já tem o DDI do Brasil colado (55 + DDD + 8/9 dígitos = 12 ou 13 dígitos)? mantém.
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return '+' + d;
  // Número local (DDD + 8/9 dígitos = 10 ou 11 dígitos): falta o +55.
  if (d.length === 10 || d.length === 11) return '+55' + d;
  // Fora dos padrões conhecidos: não arrisca, devolve o que veio.
  return original;
}

async function extrairCurriculo(caminho, mimetype) {
  const conteudo = await montarConteudo(caminho, mimetype);
  const regras = regrasSetores();
  const resp = await completar({
    max_tokens: 2000,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: INSTRUCOES + (regras ? '\n\n' + regras : '') },
      { role: 'user', content: conteudo }
    ]
  }, { pool: 'extracao' });
  const texto = resp.choices && resp.choices[0] && resp.choices[0].message.content;
  const dados = parseJSON(texto);
  if (dados && typeof dados === 'object') dados.telefone = normalizarTelefone(dados.telefone);
  return dados;
}

module.exports = { extrairCurriculo, textoDoCurriculo };
