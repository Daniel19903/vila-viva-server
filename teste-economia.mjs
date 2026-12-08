// TESTE TEMPORÁRIO do economia.js — pode apagar depois de conferir.
//
// Segurança: o teste NÃO abre o banco real (dados/vila.sqlite). Ele copia
// banco.js e economia.js para uma pasta temporária do sistema, onde o banco
// nasce vazio (já com a migração v2), e roda tudo lá. No fim, apaga a pasta.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vila-teste-economia-'))
fs.mkdirSync(path.join(tmp, 'src'))
for (const arq of ['banco.js', 'economia.js']) {
  fs.copyFileSync(path.join(aqui, 'src', arq), path.join(tmp, 'src', arq))
}
const { db, transacao } = await import(pathToFileURL(path.join(tmp, 'src', 'banco.js')).href)
const eco = await import(pathToFileURL(path.join(tmp, 'src', 'economia.js')).href)

// ---------- utilitários do teste ----------
let ok = 0
let falhas = 0
function verificar(nome, condicao, detalhe = '') {
  if (condicao) {
    ok++
    console.log('  ✔', nome)
  } else {
    falhas++
    console.log('  ✘', nome, detalhe)
  }
}
const n = (sql, ...p) => db.prepare(sql).get(...p).n
const J = 'jogador-teste'
const PAD = 'padaria-teste'
const MER = 'mercado-teste'
const saldo = () => eco.obterSaldo(J)
const estoque = (loja, id) => n('SELECT estoque n FROM produtos WHERE loja_id = ? AND id = ?', loja, id)
const indicador = (k) => n('SELECT valor n FROM indicadores_vila WHERE chave = ?', k)
const comprarX = (loja, itens, chave) => eco.comprar({ jogadorId: J, lojaId: loja, itens, chaveUnica: chave })

// "Foto" do banco: se algo falhar, a foto antes e depois tem de ser igual.
function foto() {
  return JSON.stringify({
    saldo: saldo(),
    transacoes: n('SELECT COUNT(*) n FROM transacoes'),
    compras: n('SELECT COUNT(*) n FROM compras'),
    itens: n('SELECT COUNT(*) n FROM compra_itens'),
    missoes: n('SELECT COUNT(*) n FROM missoes_concluidas'),
    estoques: db.prepare('SELECT loja_id, id, estoque FROM produtos ORDER BY loja_id, id').all(),
    indicadores: db.prepare('SELECT chave, valor FROM indicadores_vila ORDER BY chave').all(),
  })
}
// Espera um ErroEconomia com o código dado E confere que nada mudou no banco.
function recusa(nome, funcao, codigo) {
  const antes = foto()
  try {
    funcao()
    verificar(nome, false, '(não lançou erro)')
  } catch (e) {
    const certo = e instanceof eco.ErroEconomia && e.codigo === codigo
    verificar(nome, certo && foto() === antes, certo ? '(o banco mudou!)' : `(veio ${e.codigo ?? e.message})`)
  }
}

// ---------- dados de teste (só no banco temporário) ----------
db.prepare("INSERT INTO jogador (id, nome, saldo_mv) VALUES (?, 'Jogador Teste', 0)").run(J)
const insLoja = db.prepare(
  "INSERT INTO lojas (id, nome, categoria, selo, vendedor, avatar) VALUES (?, ?, 'teste', 'teste', 'Vendedor', 'v')",
)
insLoja.run(PAD, 'Padaria Teste')
insLoja.run(MER, 'Mercado Teste')
const insProd = db.prepare(
  "INSERT INTO produtos (id, loja_id, nome, descricao, icone, preco, estoque) VALUES (?, ?, ?, 'd', 'i', ?, ?)",
)
insProd.run('pao-frances', PAD, 'Pão francês', 1, 40)
insProd.run('bolo-chocolate', PAD, 'Bolo de chocolate', 18, 6)
insProd.run('sonho-recheado', PAD, 'Sonho recheado', 5, 12)
insProd.run('pao-queijo', PAD, 'Pão de queijo', 4, 0)
insProd.run('arroz', MER, 'Arroz', 6, 30)

console.log('\n[1] Saldo inicial (emissão de 120 MV)')
const emissao = eco.creditar({
  jogadorId: J, valor: 120, tipo: 'emissao', descricao: 'Saldo inicial', chaveUnica: 'saldo-inicial',
})
verificar('saldo = 120', saldo() === 120 && emissao.saldoApos === 120)
verificar('indicador mv_emitidos = 120', indicador('mv_emitidos') === 120)

console.log('\n[2] Compra simples')
const itensA = [{ produtoId: 'pao-frances', quantidade: 2 }, { produtoId: 'bolo-chocolate', quantidade: 1 }]
const c1 = comprarX(PAD, itensA, 'compra-0001-teste')
verificar('total = 20 e repetida = false', c1.total === 20 && c1.repetida === false)
verificar('saldo = 100', saldo() === 100 && c1.saldoApos === 100)
verificar('estoque: pão 38, bolo 5', estoque(PAD, 'pao-frances') === 38 && estoque(PAD, 'bolo-chocolate') === 5)
verificar('2 itens com preço pago gravado', c1.itens.length === 2 && c1.itens.every((i) => i.precoUnitario > 0))
verificar('indicadores: 1 compra, 3 itens, 20 MV gastos',
  indicador('compras_realizadas') === 1 && indicador('itens_vendidos') === 3 && indicador('mv_gastos_em_lojas') === 20)
const linha = db.prepare("SELECT tipo, valor, saldo_apos FROM transacoes WHERE chave_unica = 'compra:compra-0001-teste'").get()
verificar('transação registrada (compra, -20, saldo 100)', linha?.tipo === 'compra' && linha.valor === -20 && linha.saldo_apos === 100)

console.log('\n[3] Cliente não decide preço; itens repetidos são somados')
const c2 = comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1, preco: 0, precoUnitario: 0, total: 0 }], 'compra-0002-teste')
verificar('preço enviado pelo cliente foi ignorado (cobrou 1 MV)', c2.total === 1 && saldo() === 99)
const c3 = comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1 }, { produtoId: 'pao-frances', quantidade: 2 }], 'compra-0003-teste')
verificar('1 + 2 pães viram 1 linha de 3 unidades (3 MV)', c3.itens.length === 1 && c3.itens[0].quantidade === 3 && c3.total === 3)
verificar('saldo = 96', saldo() === 96)

console.log('\n[4] Duplicidade: mesma chave, mesmos produtos')
let antes = foto()
const r2 = comprarX(PAD, itensA, 'compra-0001-teste')
verificar('devolve o resultado original (repetida = true)', r2.repetida === true && r2.compraId === c1.compraId && r2.total === 20 && r2.saldoApos === 100)
verificar('nada foi cobrado de novo', foto() === antes)
const r3 = comprarX(PAD, [...itensA].reverse(), 'compra-0001-teste')
verificar('ordem diferente dos itens continua sendo a mesma compra', r3.repetida === true && r3.compraId === c1.compraId)
verificar('ainda nada mudou', foto() === antes)

console.log('\n[5] Chave reutilizada com dados diferentes')
recusa('quantidade diferente', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 3 }, { produtoId: 'bolo-chocolate', quantidade: 1 }], 'compra-0001-teste'), 'CHAVE_REUTILIZADA')
recusa('produto diferente', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 2 }, { produtoId: 'sonho-recheado', quantidade: 1 }], 'compra-0001-teste'), 'CHAVE_REUTILIZADA')
recusa('item a mais', () => comprarX(PAD, [...itensA, { produtoId: 'sonho-recheado', quantidade: 1 }], 'compra-0001-teste'), 'CHAVE_REUTILIZADA')
recusa('item a menos', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 2 }], 'compra-0001-teste'), 'CHAVE_REUTILIZADA')
recusa('loja diferente', () => comprarX(MER, [{ produtoId: 'arroz', quantidade: 1 }], 'compra-0001-teste'), 'CHAVE_REUTILIZADA')

console.log('\n[6] Saldo insuficiente')
recusa('17 arroz = 102 MV com saldo 96', () => comprarX(MER, [{ produtoId: 'arroz', quantidade: 17 }], 'compra-falha-001'), 'SALDO_INSUFICIENTE')
verificar('a chave da compra que falhou continua livre (arroz ainda 30)', estoque(MER, 'arroz') === 30)

console.log('\n[7] Estoque')
recusa('produto esgotado (pão de queijo)', () => comprarX(PAD, [{ produtoId: 'pao-queijo', quantidade: 1 }], 'compra-estoque-1'), 'PRODUTO_ESGOTADO')
recusa('13 sonhos com 12 em estoque', () => comprarX(PAD, [{ produtoId: 'sonho-recheado', quantidade: 13 }], 'compra-estoque-2'), 'ESTOQUE_INSUFICIENTE')
recusa('pedido misto: pão ok + pão de queijo esgotado (nada é baixado)', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1 }, { produtoId: 'pao-queijo', quantidade: 1 }], 'compra-estoque-3'), 'PRODUTO_ESGOTADO')

console.log('\n[8] Entradas inválidas')
for (const [rotulo, q] of [['0', 0], ['-1', -1], ['1,5', 1.5], ['texto "2"', '2'], ['NaN', NaN], ['Infinity', Infinity]]) {
  recusa(`quantidade ${rotulo}`, () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: q }], 'compra-valida-01'), 'ITEM_INVALIDO')
}
recusa('quantidade 21 (limite é 20)', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 21 }], 'compra-valida-01'), 'QUANTIDADE_ACIMA_DO_LIMITE')
recusa('11 + 11 do mesmo produto (soma passa do limite)', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 11 }, { produtoId: 'pao-frances', quantidade: 11 }], 'compra-valida-01'), 'QUANTIDADE_ACIMA_DO_LIMITE')
recusa('lista de itens vazia', () => comprarX(PAD, [], 'compra-valida-01'), 'ITEM_INVALIDO')
recusa('itens que não é lista', () => comprarX(PAD, 'pao', 'compra-valida-01'), 'ITEM_INVALIDO')
recusa('item nulo', () => comprarX(PAD, [null], 'compra-valida-01'), 'ITEM_INVALIDO')
recusa('produtoId que não é texto', () => comprarX(PAD, [{ produtoId: 7, quantidade: 1 }], 'compra-valida-01'), 'ITEM_INVALIDO')
recusa('produto inexistente', () => comprarX(PAD, [{ produtoId: 'nao-existe', quantidade: 1 }], 'compra-valida-01'), 'PRODUTO_NAO_ENCONTRADO')
recusa('produto de OUTRA loja (arroz na padaria)', () => comprarX(PAD, [{ produtoId: 'arroz', quantidade: 1 }], 'compra-valida-01'), 'PRODUTO_NAO_ENCONTRADO')
recusa('loja inexistente', () => comprarX('loja-fantasma', [{ produtoId: 'arroz', quantidade: 1 }], 'compra-valida-01'), 'LOJA_NAO_ENCONTRADA')
recusa('jogador inexistente', () => eco.comprar({ jogadorId: 'fantasma', lojaId: PAD, itens: [{ produtoId: 'pao-frances', quantidade: 1 }], chaveUnica: 'compra-valida-01' }), 'JOGADOR_NAO_ENCONTRADO')
recusa('chave curta demais', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1 }], 'abc'), 'CHAVE_INVALIDA')
recusa('chave ausente', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1 }], undefined), 'CHAVE_INVALIDA')
recusa('chave com caracteres perigosos', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1 }], "x'; DROP TABLE jogador;--"), 'CHAVE_INVALIDA')
recusa('chamada sem argumentos', () => eco.comprar(), 'JOGADOR_NAO_ENCONTRADO')

console.log('\n[9] Missões')
const m1 = eco.concluirMissao({ jogadorId: J, missaoId: 'entrega-padaria' })
verificar('paga 15 MV (saldo 111)', m1.recompensa === 15 && m1.saldoApos === 111 && saldo() === 111)
verificar('indicador missoes_concluidas = 1', indicador('missoes_concluidas') === 1)
const tm = db.prepare("SELECT tipo, valor FROM transacoes WHERE chave_unica = 'missao:entrega-padaria'").get()
verificar('transação registrada (pagamento, +15)', tm?.tipo === 'pagamento' && tm.valor === 15)
recusa('segunda conclusão não paga de novo', () => eco.concluirMissao({ jogadorId: J, missaoId: 'entrega-padaria' }), 'MISSAO_JA_CONCLUIDA')
recusa('missão inexistente', () => eco.concluirMissao({ jogadorId: J, missaoId: 'nao-existe' }), 'MISSAO_NAO_ENCONTRADA')
recusa('missaoId "__proto__"', () => eco.concluirMissao({ jogadorId: J, missaoId: '__proto__' }), 'MISSAO_NAO_ENCONTRADA')
recusa('missaoId "constructor"', () => eco.concluirMissao({ jogadorId: J, missaoId: 'constructor' }), 'MISSAO_NAO_ENCONTRADA')
recusa('jogador inexistente na missão', () => eco.concluirMissao({ jogadorId: 'fantasma', missaoId: 'entrega-padaria' }), 'JOGADOR_NAO_ENCONTRADO')

console.log('\n[10] Rollback: falha no meio desfaz TUDO')
antes = foto()
try {
  transacao(() => {
    comprarX(PAD, [{ produtoId: 'bolo-chocolate', quantidade: 2 }], 'compra-rollback-1')
    eco.creditar({ jogadorId: J, valor: 50, tipo: 'ajuste', descricao: 'teste', chaveUnica: 'ajuste-rollback' })
    throw new Error('falha proposital')
  })
} catch (e) {
  verificar('o erro propositalmente lançado chegou aqui', e.message === 'falha proposital')
}
verificar('saldo, estoque, compras e indicadores voltaram ao que eram', foto() === antes)
const r4 = comprarX(PAD, [{ produtoId: 'bolo-chocolate', quantidade: 2 }], 'compra-rollback-1')
verificar('a chave do rollback ficou livre e a compra funciona depois', r4.repetida === false && r4.total === 36)
verificar('saldo = 75 (111 - 36)', saldo() === 75)

console.log('\n[11] Crédito e débito avulsos')
const cr = eco.creditar({ jogadorId: J, valor: 25, tipo: 'ajuste', descricao: 'Ajuste de teste', chaveUnica: 'ajuste-0001-a' })
verificar('crédito de 25 (saldo 100)', cr.saldoApos === 100 && saldo() === 100)
antes = foto()
const cr2 = eco.creditar({ jogadorId: J, valor: 25, tipo: 'ajuste', descricao: 'Ajuste de teste', chaveUnica: 'ajuste-0001-a' })
verificar('crédito repetido devolve o original', cr2.repetida === true && cr2.transacaoId === cr.transacaoId && foto() === antes)
recusa('mesma chave com valor diferente', () => eco.creditar({ jogadorId: J, valor: 26, tipo: 'ajuste', descricao: 'Ajuste de teste', chaveUnica: 'ajuste-0001-a' }), 'CHAVE_REUTILIZADA')
recusa('débito maior que o saldo', () => eco.debitar({ jogadorId: J, valor: 101, tipo: 'ajuste', descricao: 'teste', chaveUnica: 'debito-0001-a' }), 'SALDO_INSUFICIENTE')
for (const [rotulo, v] of [['0', 0], ['-5', -5], ['1,5', 1.5], ['texto', '10'], ['acima do teto', 1_000_001]]) {
  recusa(`valor ${rotulo}`, () => eco.creditar({ jogadorId: J, valor: v, tipo: 'ajuste', descricao: 'teste', chaveUnica: 'ajuste-valido-1' }), 'VALOR_INVALIDO')
}
recusa('creditar com tipo "compra"', () => eco.creditar({ jogadorId: J, valor: 5, tipo: 'compra', descricao: 'teste', chaveUnica: 'ajuste-valido-1' }), 'TIPO_INVALIDO')
recusa('debitar com tipo "compra"', () => eco.debitar({ jogadorId: J, valor: 5, tipo: 'compra', descricao: 'teste', chaveUnica: 'ajuste-valido-1' }), 'TIPO_INVALIDO')
recusa('debitar com tipo "emissao"', () => eco.debitar({ jogadorId: J, valor: 5, tipo: 'emissao', descricao: 'teste', chaveUnica: 'ajuste-valido-1' }), 'TIPO_INVALIDO')
recusa('descrição vazia', () => eco.creditar({ jogadorId: J, valor: 5, tipo: 'ajuste', descricao: '', chaveUnica: 'ajuste-valido-1' }), 'DESCRICAO_INVALIDA')
const dbt = eco.debitar({ jogadorId: J, valor: 21, tipo: 'ajuste', descricao: 'Ajuste de teste', chaveUnica: 'debito-0002-a' })
verificar('débito de 21 (saldo 79)', dbt.saldoApos === 79 && saldo() === 79)
const chaveCompraComoMov = db.prepare("SELECT COUNT(*) n FROM transacoes WHERE chave_unica = 'compra-0001-teste'").get().n
verificar('chaves de compra, missão e ajuste ficam em espaços separados (prefixos)', chaveCompraComoMov === 0)

console.log('\n[12] Gastar EXATAMENTE todo o saldo')
const tudo = comprarX(PAD, [{ produtoId: 'bolo-chocolate', quantidade: 3 }, { produtoId: 'pao-frances', quantidade: 20 }, { produtoId: 'sonho-recheado', quantidade: 1 }], 'compra-tudo-0001')
verificar('compra de 54 + 20 + 5 = 79 MV deixa saldo 0', tudo.total === 79 && saldo() === 0)
recusa('com saldo 0, nem 1 pão', () => comprarX(PAD, [{ produtoId: 'pao-frances', quantidade: 1 }], 'compra-zero-0001'), 'SALDO_INSUFICIENTE')
verificar('saldo continua 0 (nunca negativo)', saldo() === 0)

console.log('\n[13] Integridade final do banco')
verificar('soma das transações = saldo do jogador', n('SELECT COALESCE(SUM(valor), 0) n FROM transacoes WHERE jogador_id = ?', J) === saldo())
verificar('indicador compras_realizadas = linhas em compras', indicador('compras_realizadas') === n('SELECT COUNT(*) n FROM compras'))
verificar('indicador itens_vendidos = soma das quantidades', indicador('itens_vendidos') === n('SELECT COALESCE(SUM(quantidade), 0) n FROM compra_itens'))
verificar('indicador mv_gastos_em_lojas = soma quantidade × preço pago', indicador('mv_gastos_em_lojas') === n('SELECT COALESCE(SUM(quantidade * preco_unitario), 0) n FROM compra_itens'))
verificar('indicador mv_emitidos = 120', indicador('mv_emitidos') === 120)
verificar('PRAGMA foreign_key_check sem problemas', db.prepare('PRAGMA foreign_key_check').all().length === 0)
verificar('nenhum estoque negativo', n('SELECT COUNT(*) n FROM produtos WHERE estoque < 0') === 0)
verificar('todo valor de MV é inteiro', n("SELECT COUNT(*) n FROM transacoes WHERE typeof(valor) <> 'integer' OR typeof(saldo_apos) <> 'integer'") === 0)

// ---------- limpeza ----------
db.close()
try {
  fs.rmSync(tmp, { recursive: true, force: true })
} catch {
  console.log('(não consegui apagar a pasta temporária; pode apagar à mão:', tmp, ')')
}

console.log(`\nResultado: ${ok} verificações ok, ${falhas} falha(s).`)
console.log(falhas === 0 ? 'TUDO CERTO ✅' : 'HÁ FALHAS ❌ — não avance.')
process.exitCode = falhas === 0 ? 0 : 1