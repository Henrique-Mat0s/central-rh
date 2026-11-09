// Dados de demonstração. Tudo aqui é INVENTADO: nomes com sobrenome de fantasia,
// e-mails @exemplo.com e telefone zerado. Nenhum currículo real entra neste arquivo.
// Usado por scripts/dados-demo.js (grava no banco) e scripts/sandbox.js (só em memória).

const HORA = 3600 * 1000;

// [nome, sexo declarado, idade, cargo, setor, escolaridade, anos, cidade, habilidades, origem, status]
const PESSOAS = [
  ['Ana Exemplo',           'F', 34, 'Analista fiscal',        'Financeiro', 'Superior',      9,  'São Paulo',      ['Apuração de impostos', 'Conciliação', 'ERP'],        'upload',   'Entrevistar'],
  ['Bruno Modelo',          'M', 41, 'Supervisor de vendas',   'Comercial',  'Superior',      12, 'Campinas',       ['Negociação', 'CRM', 'Prospecção'],                   'email',    'Triado'],
  ['Carla Amostra',         '',  29, 'Analista de RH',         'RH',         'Superior',      6,  'São Paulo',      ['Recrutamento', 'eSocial', 'Folha de pagamento'],     'whatsapp', 'Novo'],
  ['Diego Fictício',        'M', 26, 'Auxiliar de logística',  'Logística',  'Médio',         4,  'Curitiba',       ['Empilhadeira', 'Conferência', 'WMS'],                'upload',   'Novo'],
  ['Fernanda Demonstração', 'F', 47, 'Operadora de máquina',   'Produção',   'Médio',         19, 'Campinas',       ['Setup de máquina', 'NR-12', 'Controle de processo'], 'email',    'Triado'],
  ['Gustavo Teste',         '',  38, 'Mecânico de manutenção', 'Produção',   'Técnico',       14, 'Belo Horizonte', ['Manutenção preventiva', 'Hidráulica', 'Solda'],      'whatsapp', 'Novo'],
  ['Helena Ensaio',         'F', 52, 'Gerente industrial',     'Direção',    'Pós-graduação', 24, 'Curitiba',       ['Planejamento', 'Lean', 'Custos'],                    'upload',   'Novo'],
  ['Igor Protótipo',        'M', 23, 'Assistente comercial',   'Comercial',  'Superior',      2,  'São Paulo',      ['Atendimento', 'Orçamentos', 'Planilhas'],            'email',    'Descartado']
];

const NOMES_DISC = { D: 'Dominância', I: 'Influência', S: 'Estabilidade', C: 'Conformidade' };

// Dois perfis DISC já gerados, para o selo, o filtro e o quadro do perfil aparecerem.
const DISC_PRONTOS = {
  0: {
    escores: { D: 14, I: 12, S: 28, C: 46 }, perfil: 'C', secundario: 'S', titulo: 'Analista metódico',
    resumo: 'Tende a trabalhar por dado e conferência, com atenção a norma e registro. Provavelmente prefere fechar a informação antes de se comprometer com um número.',
    pontos_fortes: ['Preciso e atento a detalhe', 'Segue norma e procedimento', 'Decide com base em dado'],
    cuidados: ['Pode travar buscando perfeição', 'Desconforto com improviso e regra pouco clara'],
    ambiente_ideal: 'Funções de qualidade, fiscal, contabilidade e processo com norma.',
    perguntas_entrevista: ['Conte de quando precisou entregar algo sem ter todas as informações.', 'O que você faz quando a regra atrapalha o resultado?'],
    evidencias: ['Nove anos na mesma área', 'Descreve rotinas de conferência e conciliação'],
    confianca: 'media'
  },
  1: {
    escores: { D: 43, I: 29, S: 15, C: 13 }, perfil: 'D', secundario: 'I', titulo: 'Executor de resultado',
    resumo: 'Tende a assumir a frente do problema e a cobrar resultado rápido. Provavelmente rende mais com meta clara e autonomia para decidir.',
    pontos_fortes: ['Toma decisão rápido', 'Foco em meta e resultado', 'Age com autonomia'],
    cuidados: ['Impaciência com processo lento', 'Pode soar ríspido com a equipe'],
    ambiente_ideal: 'Funções com meta clara, autonomia e problema para resolver.',
    perguntas_entrevista: ['Conte uma vez em que você discordou do seu chefe. O que fez?', 'Como você reage quando precisa esperar a decisão de outra pessoa?'],
    evidencias: ['Promoção a supervisor', 'Cita metas e carteira de clientes'],
    confianca: 'alta'
  }
};

function emailDe(nome) {
  return nome.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]+/g, '.') + '@exemplo.com';
}

function candidatos(prefixo = 'demo-cand-') {
  const agora = Date.now();
  return PESSOAS.map(([nome, sexo, idade, cargo, setor, esc, anos, cidade, habs, origem, status], i) => {
    const quando = new Date(agora - (i * 5 + 1) * HORA);
    const doc = {
      _id: prefixo + (i + 1),
      demo: true,
      origem,
      contato_origem: '',
      arquivo: null, mimetype: 'application/pdf',
      status,
      processado: true, erro: null,
      nome,
      dados: {
        nome, sexo, idade,
        email: emailDe(nome),
        telefone: '(00) 00000-0000',
        cidade, cargo_pretendido: cargo, setor, escolaridade: esc,
        anos_experiencia: anos, pretensao_salarial: '',
        resumo: `Perfil de demonstração: ${anos} anos de experiência, atuação como ${cargo.toLowerCase()}.`,
        habilidades: habs, idiomas: i % 3 === 0 ? ['Inglês intermediário'] : [],
        experiencias: [{ cargo, empresa: 'Empresa Exemplo Ltda.', periodo: `${2026 - anos} - 2026`, descricao: 'Rotina da função, com equipe e metas do setor.' }],
        formacoes: [{ instituicao: 'Instituição de Ensino Exemplo', curso: cargo, nivel: esc, conclusao: String(2026 - anos) }]
      },
      recebido_em: quando,
      atualizado_em: quando
    };
    const disc = DISC_PRONTOS[i];
    if (disc) {
      doc.disc = {
        ...disc,
        perfil_nome: NOMES_DISC[disc.perfil],
        secundario_nome: NOMES_DISC[disc.secundario],
        metodo: 'demonstracao', base: 'dados',
        gerado_em: new Date(agora - (i + 1) * HORA), por: 'Demonstração'
      };
    }
    return doc;
  });
}

function vagas(prefixo = 'demo-vaga-') {
  const agora = Date.now();
  return [
    { _id: prefixo + 1, demo: true, titulo: 'Analista fiscal', setor: 'Financeiro', senioridade: 'Pleno', local: 'Unidade Exemplo', descricao: 'Apuração de impostos, obrigações acessórias e conciliação.', habilidades: ['Apuração de impostos', 'ERP'], status: 'Aberta', criada_em: new Date(agora - 30 * HORA) },
    { _id: prefixo + 2, demo: true, titulo: 'Operador de máquina', setor: 'Produção', senioridade: 'Pleno', local: 'Unidade Exemplo', descricao: 'Operação de máquina, setup e controle de processo. Turno rotativo.', habilidades: ['Setup de máquina', 'NR-12'], status: 'Aberta', criada_em: new Date(agora - 50 * HORA) },
    { _id: prefixo + 3, demo: true, titulo: 'Assistente comercial', setor: 'Comercial', senioridade: 'Júnior', local: 'Unidade Exemplo', descricao: 'Atendimento a clientes, orçamentos e apoio à equipe de vendas.', habilidades: ['Atendimento', 'Planilhas'], status: 'Pausada', criada_em: new Date(agora - 70 * HORA) }
  ];
}

// Triagem já feita em duas vagas, para o ranking e a contagem de avaliados aparecerem.
function ranqueamentos(prefixoVaga = 'demo-vaga-', prefixoCand = 'demo-cand-') {
  const agora = new Date();
  const nota = (vaga, cand, n, recomendacao, resumo, pontos_fortes, lacunas) => ({
    chave: `${prefixoVaga}${vaga}:${prefixoCand}${cand}`, demo: true,
    vaga_id: prefixoVaga + vaga, candidato_id: prefixoCand + cand,
    nota: n, resumo, pontos_fortes, lacunas, recomendacao, triado_em: agora
  });
  return [
    nota(1, 1, 88, 'Entrevistar', 'Aderência boa ao que a vaga pede.', ['Experiência na área fiscal', 'Domínio de ERP'], []),
    nota(2, 5, 82, 'Entrevistar', 'Aderência boa ao que a vaga pede.', ['Longa experiência em operação', 'Conhece NR-12'], []),
    nota(2, 6, 61, 'Talvez', 'Aderência parcial: vem da manutenção, não da operação.', ['Conhece as máquinas'], ['Sem experiência como operador'])
  ];
}

module.exports = { candidatos, vagas, ranqueamentos };
