// =============================================================================
// economia.js — regras financeiras da VILA VIVA (Moeda Vila, MV)
//
// O SERVIDOR é a única autoridade sobre saldo, compras e recompensas.
// Este módulo NÃO deve ser exposto direto ao cliente: as rotas chamam estas
// funções depois de validar quem é o jogador.
//
// Garantias:
//   • valores sempre INTEIROS (sem arredondamento);
//   • preço e recompensa vêm do banco / do catálogo do servidor, nunca do cliente;
//   • cada operação roda dentro de uma transação (ou grava tudo, ou nada);
//   • saldo nunca fica negativo;
//   • operação repetida (mesma chave) não cobra nem paga duas vezes.
// =============================================================================
import { db, transacao } from './banco.js'

// ---------------------------------------------------------------------------
// Erro com código estável (as rotas usam o código para responder ao jogo)
// ---------------------------------------------------------------------------
export class ErroEconomia extends Error {
  constructor(codigo, mensagem, detalhes = {}) {
    super(mensagem)
    this.name = 'ErroEconomia'
    this.codigo = codigo
    this.detalhes = detalhes
  }
}

const LIMITES = Object.freeze({
  QUANTIDADE_POR_ITEM: 20, // máximo de unidades de um mesmo produto por compra
  ITENS_NO_PEDIDO: 50, // máximo de linhas recebidas do cliente
  PRODUTOS_DISTINTOS: 20, // máximo de produtos diferentes por compra
  VALOR_MOVIMENTO: 1_000_000, // teto de um crédito/débito avulso
})

// Catálogo TEMPORÁRIO de missões (a recompensa é decidida aqui, no servidor).
// Quando houver mais missões, isto migra para uma tabela no banco.
const MISSOES = Object.freeze({
  'entrega-padaria': Object.freeze({ nome: 'Entrega na padaria', recompensa: 15 }),
})

// Prefixos separam os "espaços" de chaves: uma chave enviada pelo cliente numa
// compra nunca colide com a chave de uma missão nem com a de um ajuste.
const PREFIXO_COMPRA = 'compra:'
const PREFIXO_MISSAO = 'missao:'
const PREFIXO_MOVIMENTO = 'mov:'

// ---------------------------------------------------------------------------
// Validações pequenas e reutilizáveis
// ---------------------------------------------------------------------------
const ehInteiro = (n) => typeof n === 'number' && Number.isSafeInteger(n)
const ehTexto = (t, max = 64) => typeof t === 'string' && t.length > 0 && t.length <= max
const REGEX_CHAVE = /^[A-Za-z0-9._:-]{8,100}$/

function exigirJogadorId(jogadorId) {
  if (!ehTexto(jogadorId)) {
    throw new ErroEconomia('JOGADOR_NAO_ENCONTRADO', 'Jogador inválido.')
  }
}

function exigirChave(chaveUnica) {
  if (typeof chaveUnica !== 'string' || !REGEX_CHAVE.test(chaveUnica)) {
    throw new ErroEconomia(
      'CHAVE_INVALIDA',
      'A chave da operação deve ter de 8 a 100 caracteres (letras, números, . _ : -).',
    )
  }
}

// ---------------------------------------------------------------------------
// Núcleo: aplica UM movimento no saldo e registra em `transacoes`.
// Só roda dentro de uma transação aberta (quem chama garante isso).
// ---------------------------------------------------------------------------
function aplicarMovimento({ jogadorId, valor, tipo, descricao, chave }) {
  const jogador = db.prepare('SELECT saldo_mv FROM jogador WHERE id = ?').get(jogadorId)
  if (!jogador) {
    throw new ErroEconomia('JOGADOR_NAO_ENCONTRADO', 'Jogador não encontrado.')
  }

  const saldoApos = jogador.saldo_mv + valor
  if (!Number.isSafeInteger(saldoApos)) {
    throw new ErroEconomia('VALOR_INVALIDO', 'Valor fora do limite permitido.')
  }
  if (saldoApos < 0) {
    throw new ErroEconomia('SALDO_INSUFICIENTE', 'Saldo insuficiente.', {
      saldo: jogador.saldo_mv,
      necessario: -valor,
    })
  }

  // Segunda barreira: o UPDATE só vale se o saldo continuar suficiente.
  const alterou = db
    .prepare('UPDATE jogador SET saldo_mv = saldo_mv + ? WHERE id = ? AND saldo_mv + ? >= 0')
    .run(valor, jogadorId, valor)
  if (alterou.changes !== 1) {
    throw new ErroEconomia('SALDO_INSUFICIENTE', 'Saldo insuficiente.', {
      saldo: jogador.saldo_mv,
      necessario: -valor,
    })
  }

  const registro = db
    .prepare(
      `INSERT INTO transacoes (jogador_id, tipo, descricao, valor, saldo_apos, chave_unica)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(jogadorId, tipo, descricao, valor, saldoApos, chave)

  return { transacaoId: Number(registro.lastInsertRowid), saldoApos }
}

function buscarMovimentoPorChave(jogadorId, chave) {
  return db
    .prepare(
      `SELECT id, tipo, valor, saldo_apos FROM transacoes
       WHERE jogador_id = ? AND chave_unica = ?`,
    )
    .get(jogadorId, chave)
}

// ---------------------------------------------------------------------------
// obterSaldo — leitura simples
// ---------------------------------------------------------------------------
export function obterSaldo(jogadorId) {
  exigirJogadorId(jogadorId)
  const jogador = db.prepare('SELECT saldo_mv FROM jogador WHERE id = ?').get(jogadorId)
  if (!jogador) {
    throw new ErroEconomia('JOGADOR_NAO_ENCONTRADO', 'Jogador não encontrado.')
  }
  return jogador.saldo_mv
}

// ---------------------------------------------------------------------------
// creditar / debitar — movimentos avulsos (uso INTERNO: missões, Banco
// Comunitário, ajustes). Exigem chave única; repetir a mesma chave com os
// mesmos dados devolve o resultado original sem mexer no saldo.
// "compra" não é permitido aqui: compras só nascem em comprar().
// ---------------------------------------------------------------------------
function movimentoAvulso({ jogadorId, valor, tipo, descricao, chaveUnica }, sinal, tiposPermitidos) {
  exigirJogadorId(jogadorId)
  if (!ehInteiro(valor) || valor < 1 || valor > LIMITES.VALOR_MOVIMENTO) {
    throw new ErroEconomia(
      'VALOR_INVALIDO',
      `O valor deve ser um inteiro entre 1 e ${LIMITES.VALOR_MOVIMENTO}.`,
    )
  }
  if (!tiposPermitidos.includes(tipo)) {
    throw new ErroEconomia('TIPO_INVALIDO', `Tipo não permitido: ${String(tipo)}.`)
  }
  if (!ehTexto(descricao, 200)) {
    throw new ErroEconomia('DESCRICAO_INVALIDA', 'Descrição obrigatória (até 200 caracteres).')
  }
  exigirChave(chaveUnica)

  const chave = PREFIXO_MOVIMENTO + chaveUnica
  const valorComSinal = sinal * valor

  return transacao(() => {
    const anterior = buscarMovimentoPorChave(jogadorId, chave)
    if (anterior) {
      if (anterior.tipo === tipo && anterior.valor === valorComSinal) {
        return {
          repetida: true,
          transacaoId: anterior.id,
          tipo,
          valor: valorComSinal,
          saldoApos: anterior.saldo_apos,
        }
      }
      throw new ErroEconomia(
        'CHAVE_REUTILIZADA',
        'Esta chave já foi usada em outra operação diferente.',
      )
    }

    const { transacaoId, saldoApos } = aplicarMovimento({
      jogadorId,
      valor: valorComSinal,
      tipo,
      descricao,
      chave,
    })
    return { repetida: false, transacaoId, tipo, valor: valorComSinal, saldoApos }
  })
}

export function creditar(dados = {}) {
  return movimentoAvulso(dados, +1, ['emissao', 'pagamento', 'ajuste'])
}

export function debitar(dados = {}) {
  return movimentoAvulso(dados, -1, ['pagamento', 'ajuste'])
}

// ---------------------------------------------------------------------------
// comprar — a compra completa, numa única transação
// ---------------------------------------------------------------------------

// Confere o formato do pedido e junta itens repetidos (ex.: 1 pão + 2 pães = 3 pães).
// O cliente só diz O QUE e QUANTO. Qualquer preço enviado por ele é ignorado.
function normalizarPedido({ jogadorId, lojaId, itens, chaveUnica }) {
  exigirJogadorId(jogadorId)
  if (!ehTexto(lojaId)) {
    throw new ErroEconomia('LOJA_NAO_ENCONTRADA', 'Loja inválida.')
  }
  exigirChave(chaveUnica)

  if (!Array.isArray(itens) || itens.length < 1 || itens.length > LIMITES.ITENS_NO_PEDIDO) {
    throw new ErroEconomia('ITEM_INVALIDO', 'O pedido precisa de pelo menos 1 item.')
  }

  const porProduto = new Map()
  for (const item of itens) {
    if (
      item === null ||
      typeof item !== 'object' ||
      !ehTexto(item.produtoId) ||
      !ehInteiro(item.quantidade) ||
      item.quantidade < 1
    ) {
      throw new ErroEconomia('ITEM_INVALIDO', 'Item inválido: use produtoId e quantidade inteira (mínimo 1).')
    }
    const soma = (porProduto.get(item.produtoId) ?? 0) + item.quantidade
    if (soma > LIMITES.QUANTIDADE_POR_ITEM) {
      throw new ErroEconomia(
        'QUANTIDADE_ACIMA_DO_LIMITE',
        `No máximo ${LIMITES.QUANTIDADE_POR_ITEM} unidades de cada produto por compra.`,
        { produtoId: item.produtoId },
      )
    }
    porProduto.set(item.produtoId, soma)
  }
  if (porProduto.size > LIMITES.PRODUTOS_DISTINTOS) {
    throw new ErroEconomia('ITEM_INVALIDO', 'Produtos demais em uma única compra.')
  }

  return {
    jogadorId,
    lojaId,
    chave: PREFIXO_COMPRA + chaveUnica,
    itens: [...porProduto].map(([produtoId, quantidade]) => ({ produtoId, quantidade })),
  }
}

// Monta a resposta SEMPRE a partir do que está gravado no banco.
// Assim a primeira resposta e as repetições são idênticas (exceto `repetida`).
function montarResultadoCompra(compraId, repetida) {
  const cabecalho = db
    .prepare(
      `SELECT c.id, c.loja_id, t.valor, t.saldo_apos
       FROM compras c JOIN transacoes t ON t.id = c.transacao_id
       WHERE c.id = ?`,
    )
    .get(compraId)

  const linhas = db
    .prepare(
      `SELECT ci.produto_id, ci.quantidade, ci.preco_unitario, p.nome
       FROM compra_itens ci
       JOIN produtos p ON p.loja_id = ci.loja_id AND p.id = ci.produto_id
       WHERE ci.compra_id = ?
       ORDER BY ci.produto_id`,
    )
    .all(compraId)

  return {
    repetida,
    compraId: Number(cabecalho.id),
    lojaId: cabecalho.loja_id,
    itens: linhas.map((l) => ({
      produtoId: l.produto_id,
      nome: l.nome,
      quantidade: l.quantidade,
      precoUnitario: l.preco_unitario,
      subtotal: l.quantidade * l.preco_unitario,
    })),
    total: -cabecalho.valor,
    saldoApos: cabecalho.saldo_apos,
  }
}

// A chave já existe: é a MESMA compra (devolve o original) ou outra (erro)?
function reproduzirCompra(anterior, pedido) {
  const compra =
    anterior.tipo === 'compra'
      ? db.prepare('SELECT id, loja_id FROM compras WHERE transacao_id = ?').get(anterior.id)
      : undefined
  if (!compra) {
    throw new ErroEconomia('CHAVE_REUTILIZADA', 'Esta chave já foi usada em outra operação.')
  }

  const gravados = new Map(
    db
      .prepare('SELECT produto_id, quantidade FROM compra_itens WHERE compra_id = ?')
      .all(compra.id)
      .map((l) => [l.produto_id, l.quantidade]),
  )

  const mesmaCompra =
    compra.loja_id === pedido.lojaId &&
    gravados.size === pedido.itens.length &&
    pedido.itens.every((i) => gravados.get(i.produtoId) === i.quantidade)

  if (!mesmaCompra) {
    throw new ErroEconomia(
      'CHAVE_REUTILIZADA',
      'Esta chave de compra já foi usada com produtos ou quantidades diferentes. Nada foi cobrado.',
    )
  }
  return montarResultadoCompra(compra.id, true)
}

export function comprar(dados = {}) {
  const pedido = normalizarPedido(dados ?? {})

  return transacao(() => {
    // 1) Mesma chave? Resolve ANTES de olhar estoque/saldo (que podem ter mudado).
    const anterior = buscarMovimentoPorChave(pedido.jogadorId, pedido.chave)
    if (anterior) return reproduzirCompra(anterior, pedido)

    // 2) Jogador e loja existem?
    const jogador = db.prepare('SELECT 1 AS ok FROM jogador WHERE id = ?').get(pedido.jogadorId)
    if (!jogador) {
      throw new ErroEconomia('JOGADOR_NAO_ENCONTRADO', 'Jogador não encontrado.')
    }
    const loja = db.prepare('SELECT nome FROM lojas WHERE id = ?').get(pedido.lojaId)
    if (!loja) {
      throw new ErroEconomia('LOJA_NAO_ENCONTRADA', 'Loja não encontrada.')
    }

    // 3) Confere TODOS os itens e calcula o total com os preços do banco.
    //    Nada é gravado nesta fase.
    const linhas = []
    let total = 0
    for (const { produtoId, quantidade } of pedido.itens) {
      const produto = db
        .prepare('SELECT nome, preco, estoque FROM produtos WHERE loja_id = ? AND id = ?')
        .get(pedido.lojaId, produtoId)
      if (!produto) {
        throw new ErroEconomia('PRODUTO_NAO_ENCONTRADO', 'Produto não existe nesta loja.', { produtoId })
      }
      if (produto.estoque === 0) {
        throw new ErroEconomia('PRODUTO_ESGOTADO', `${produto.nome} está esgotado.`, { produtoId })
      }
      if (produto.estoque < quantidade) {
        throw new ErroEconomia(
          'ESTOQUE_INSUFICIENTE',
          `Só há ${produto.estoque} unidade(s) de ${produto.nome}.`,
          { produtoId, disponivel: produto.estoque },
        )
      }
      total += produto.preco * quantidade
      linhas.push({ produtoId, quantidade, preco: produto.preco })
    }
    if (!Number.isSafeInteger(total) || total < 1) {
      throw new ErroEconomia('ITEM_INVALIDO', 'Total da compra inválido.')
    }

    // 4) Cobra (recusa se o saldo não cobrir) e registra a transação.
    const { transacaoId } = aplicarMovimento({
      jogadorId: pedido.jogadorId,
      valor: -total,
      tipo: 'compra',
      descricao: `Compra em ${loja.nome}`,
      chave: pedido.chave,
    })

    // 5) Grava a compra, baixa o estoque e guarda o preço pago em cada item.
    const compra = db
      .prepare('INSERT INTO compras (jogador_id, loja_id, transacao_id) VALUES (?, ?, ?)')
      .run(pedido.jogadorId, pedido.lojaId, transacaoId)
    const compraId = Number(compra.lastInsertRowid)

    for (const l of linhas) {
      const baixa = db
        .prepare(
          `UPDATE produtos SET estoque = estoque - ?
           WHERE loja_id = ? AND id = ? AND estoque >= ?`,
        )
        .run(l.quantidade, pedido.lojaId, l.produtoId, l.quantidade)
      if (baixa.changes !== 1) {
        throw new ErroEconomia('ESTOQUE_INSUFICIENTE', 'O estoque mudou durante a compra.', {
          produtoId: l.produtoId,
        })
      }
      db.prepare(
        `INSERT INTO compra_itens (compra_id, loja_id, produto_id, quantidade, preco_unitario)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(compraId, pedido.lojaId, l.produtoId, l.quantidade, l.preco)
    }

    return montarResultadoCompra(compraId, false)
  })
}

// ---------------------------------------------------------------------------
// concluirMissao — paga a recompensa UMA vez
// A recompensa vem do catálogo do servidor. ATENÇÃO: esta função confia que
// quem a chama já verificou que a missão foi cumprida (essa checagem virá com
// a rota de missões). Por isso ela não deve ser ligada direto a um botão.
// ---------------------------------------------------------------------------
export function concluirMissao({ jogadorId, missaoId } = {}) {
  exigirJogadorId(jogadorId)
  if (!ehTexto(missaoId) || !Object.hasOwn(MISSOES, missaoId)) {
    throw new ErroEconomia('MISSAO_NAO_ENCONTRADA', 'Missão não encontrada.')
  }
  const missao = MISSOES[missaoId]

  return transacao(() => {
    const jogador = db.prepare('SELECT 1 AS ok FROM jogador WHERE id = ?').get(jogadorId)
    if (!jogador) {
      throw new ErroEconomia('JOGADOR_NAO_ENCONTRADO', 'Jogador não encontrado.')
    }

    const jaFeita = db
      .prepare('SELECT 1 AS ok FROM missoes_concluidas WHERE jogador_id = ? AND missao_id = ?')
      .get(jogadorId, missaoId)
    if (jaFeita) {
      throw new ErroEconomia('MISSAO_JA_CONCLUIDA', 'Esta missão já foi concluída e paga.')
    }

    const { saldoApos } = aplicarMovimento({
      jogadorId,
      valor: missao.recompensa,
      tipo: 'pagamento',
      descricao: `Missão: ${missao.nome}`,
      chave: PREFIXO_MISSAO + missaoId,
    })
    db.prepare(
      'INSERT INTO missoes_concluidas (jogador_id, missao_id, recompensa) VALUES (?, ?, ?)',
    ).run(jogadorId, missaoId, missao.recompensa)

    return { missaoId, nome: missao.nome, recompensa: missao.recompensa, saldoApos }
  })
}