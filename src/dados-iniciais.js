import { db, transacao } from './banco.js'

// Saldo inicial do jogador (Moeda Vila, fictícia).
// Registrado no histórico como "emissão", para toda moeda ter origem rastreável.
export const JOGADOR_PADRAO = 'jogador-1'
export const SALDO_INICIAL = 120

const LOJAS = [
  {
    id: 'padaria-ana',
    nome: 'Padaria da Ana',
    categoria: 'Padaria',
    selo: 'Produção Local',
    vendedor: 'Ana',
    avatar: '👩‍🍳',
    produtos: [
      { id: 'pao-frances', nome: 'Pão francês', descricao: 'Quentinho, saído do forno.', icone: '🥖', preco: 1, estoque: 40 },
      { id: 'bolo-chocolate', nome: 'Bolo de chocolate', descricao: 'Fatia generosa com cobertura.', icone: '🍰', preco: 18, estoque: 6 },
      { id: 'sonho-recheado', nome: 'Sonho recheado', descricao: 'Creme de baunilha.', icone: '🍩', preco: 5, estoque: 12 },
      { id: 'pao-queijo', nome: 'Pão de queijo', descricao: 'Porção com 6 unidades.', icone: '🧀', preco: 4, estoque: 0 },
    ],
  },
  {
    id: 'mercado-seu-ze',
    nome: 'Mercado do Seu Zé',
    categoria: 'Mercado',
    selo: 'Produtores Locais',
    vendedor: 'Seu Zé',
    avatar: '👨‍🌾',
    produtos: [
      { id: 'arroz', nome: 'Arroz 1 kg', descricao: 'Grãos selecionados.', icone: '🍚', preco: 6, estoque: 30 },
      { id: 'feijao', nome: 'Feijão 1 kg', descricao: 'Direto do produtor.', icone: '🫘', preco: 7, estoque: 25 },
      { id: 'leite', nome: 'Leite 1 L', descricao: 'Fresco, de fazenda da região.', icone: '🥛', preco: 5, estoque: 18 },
      { id: 'ovos', nome: 'Dúzia de ovos', descricao: 'Ovos caipiras.', icone: '🥚', preco: 9, estoque: 10 },
    ],
  },
]

export function cadastrarDadosIniciais() {
  transacao(() => {
    // Lojas e produtos: só se a tabela estiver vazia
    const { total } = db.prepare('SELECT COUNT(*) AS total FROM lojas').get()
    if (total === 0) {
      const inserirLoja = db.prepare(
        'INSERT INTO lojas (id, nome, categoria, selo, vendedor, avatar) VALUES (?, ?, ?, ?, ?, ?)',
      )
      const inserirProduto = db.prepare(
        'INSERT INTO produtos (id, loja_id, nome, descricao, icone, preco, estoque) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      for (const loja of LOJAS) {
        inserirLoja.run(loja.id, loja.nome, loja.categoria, loja.selo, loja.vendedor, loja.avatar)
        for (const p of loja.produtos) {
          inserirProduto.run(p.id, loja.id, p.nome, p.descricao, p.icone, p.preco, p.estoque)
        }
      }
    }

    // Jogador inicial: só se ainda não existir
    const existe = db.prepare('SELECT 1 AS ok FROM jogador WHERE id = ?').get(JOGADOR_PADRAO)
    if (!existe) {
      db.prepare('INSERT INTO jogador (id, nome, saldo_mv) VALUES (?, ?, ?)').run(
        JOGADOR_PADRAO,
        'Jogador',
        SALDO_INICIAL,
      )
      db.prepare(
        `INSERT INTO transacoes (jogador_id, tipo, descricao, valor, saldo_apos, chave_unica)
         VALUES (?, 'emissao', 'Saldo inicial de boas-vindas', ?, ?, 'saldo-inicial')`,
      ).run(JOGADOR_PADRAO, SALDO_INICIAL, SALDO_INICIAL)
    }
  })
}