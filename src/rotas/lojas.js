import { Router } from 'express'
import { db } from '../banco.js'

const rotas = Router()

const buscarLoja = db.prepare(
  'SELECT id, nome, categoria, selo, vendedor, avatar FROM lojas WHERE id = ?',
)
const buscarProdutos = db.prepare(
  `SELECT id, nome, descricao, icone, preco, estoque
     FROM produtos WHERE loja_id = ? ORDER BY rowid`,
)

// GET /api/lojas/padaria-ana  ->  dados da loja + produtos
rotas.get('/:id', (req, res) => {
  const loja = buscarLoja.get(req.params.id)
  if (!loja) {
    return res.status(404).json({ erro: 'Loja sem catálogo cadastrado.' })
  }
  const produtos = buscarProdutos.all(req.params.id)
  res.json({ ...loja, produtos })
})

export default rotas