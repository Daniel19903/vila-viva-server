import express from 'express'
import cors from 'cors'
import { cadastrarDadosIniciais } from './dados-iniciais.js'
import rotasLojas from './rotas/lojas.js'
import rotasJogador from './rotas/jogador.js'

const PORTA = Number(process.env.PORT) || 3001

// Garante lojas, produtos e jogador no banco (não duplica se já existirem)
cadastrarDadosIniciais()

const app = express()

// Só o site do jogo (Vite) pode chamar a API
app.use(cors({ origin: ['http://localhost:5173', 'http://127.0.0.1:5173'] }))

// Limita o tamanho do corpo das requisições (proteção básica)
app.use(express.json({ limit: '10kb' }))

// Rota simples para saber se o servidor está de pé
app.get('/api/saude', (_req, res) => {
  res.json({ ok: true })
})

app.use('/api/lojas', rotasLojas)
app.use('/api', rotasJogador)

// Qualquer outro caminho
app.use((_req, res) => {
  res.status(404).json({ erro: 'Rota não encontrada.' })
})

// Erros inesperados: não vazam detalhes internos
app.use((erro, _req, res, _next) => {
  console.error(erro)
  res.status(500).json({ erro: 'Erro interno do servidor.' })
})

app.listen(PORTA, () => {
  console.log(`Servidor da VILA VIVA em http://localhost:${PORTA}`)
})