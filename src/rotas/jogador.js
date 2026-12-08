// Rotas do jogador: saldo e compra.
// O servidor decide TUDO: o cliente só diz o que quer comprar e manda uma chave
// de operação. Preço, total e saldo nunca vêm do cliente.
import { Router } from 'express'
import { ErroEconomia, obterSaldo, comprar } from '../economia.js'

const rotas = Router()

// Por enquanto existe um único jogador, definido AQUI no servidor
// (o cliente não escolhe quem ele é). Login/sessão vêm depois.
const JOGADOR_ATUAL = 'jogador-1'

// Código do erro de regra -> status HTTP
const STATUS_POR_CODIGO = {
  CHAVE_INVALIDA: 400,
  ITEM_INVALIDO: 400,
  QUANTIDADE_ACIMA_DO_LIMITE: 400,
  VALOR_INVALIDO: 400,
  TIPO_INVALIDO: 400,
  DESCRICAO_INVALIDA: 400,
  JOGADOR_NAO_ENCONTRADO: 404,
  LOJA_NAO_ENCONTRADA: 404,
  PRODUTO_NAO_ENCONTRADO: 404,
  MISSAO_NAO_ENCONTRADA: 404,
  CHAVE_REUTILIZADA: 409,
  PRODUTO_ESGOTADO: 409,
  ESTOQUE_INSUFICIENTE: 409,
  MISSAO_JA_CONCLUIDA: 409,
  SALDO_INSUFICIENTE: 422,
}

// Erro de regra vira resposta limpa; qualquer outro erro segue para o
// tratador geral do servidor (500, sem vazar detalhes internos).
function responderErro(erro, res, next) {
  if (erro instanceof ErroEconomia) {
    const status = STATUS_POR_CODIGO[erro.codigo] ?? 400
    return res.status(status).json({
      erro: erro.message,
      codigo: erro.codigo,
      detalhes: erro.detalhes,
    })
  }
  return next(erro)
}

// GET /api/jogador/saldo  ->  { saldo: 120 }
rotas.get('/jogador/saldo', (_req, res, next) => {
  try {
    res.json({ saldo: obterSaldo(JOGADOR_ATUAL) })
  } catch (erro) {
    responderErro(erro, res, next)
  }
})

// POST /api/lojas/padaria-ana/comprar
// corpo: { "chaveUnica": "...", "itens": [{ "produtoId": "pao-frances", "quantidade": 2 }] }
// 201 = compra nova | 200 = a MESMA compra reenviada (resultado original, sem nova cobrança)
rotas.post('/lojas/:lojaId/comprar', (req, res, next) => {
  try {
    const corpo = req.body ?? {}
    const resultado = comprar({
      jogadorId: JOGADOR_ATUAL,
      lojaId: req.params.lojaId,
      itens: corpo.itens,
      chaveUnica: corpo.chaveUnica,
    })
    res.status(resultado.repetida ? 200 : 201).json(resultado)
  } catch (erro) {
    responderErro(erro, res, next)
  }
})

export default rotas