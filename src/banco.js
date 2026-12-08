import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

// O arquivo do banco fica em server/dados/vila.sqlite
const pastaDados = fileURLToPath(new URL('../dados/', import.meta.url))
fs.mkdirSync(pastaDados, { recursive: true })

export const db = new DatabaseSync(path.join(pastaDados, 'vila.sqlite'))

// Chaves estrangeiras ligadas, modo WAL (mais rápido e seguro) e espera se o banco estiver ocupado
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 3000;
`)

// Valores em Moeda Vila (MV) são sempre INTEIROS: evita erro de arredondamento.
// Moeda fictícia, sem relação com dinheiro real.
db.exec(`
  CREATE TABLE IF NOT EXISTS jogador (
    id        TEXT PRIMARY KEY,
    nome      TEXT NOT NULL,
    saldo_mv  INTEGER NOT NULL CHECK (saldo_mv >= 0),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS transacoes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    jogador_id  TEXT NOT NULL REFERENCES jogador(id),
    tipo        TEXT NOT NULL CHECK (tipo IN ('emissao', 'compra', 'pagamento', 'ajuste')),
    descricao   TEXT NOT NULL,
    valor       INTEGER NOT NULL,                       -- positivo = entrada, negativo = saída
    saldo_apos  INTEGER NOT NULL CHECK (saldo_apos >= 0),
    chave_unica TEXT,                                   -- impede operação repetida
    criada_em   TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (jogador_id, chave_unica)
  );

  CREATE TABLE IF NOT EXISTS missoes_concluidas (
    jogador_id   TEXT NOT NULL REFERENCES jogador(id),
    missao_id    TEXT NOT NULL,
    recompensa   INTEGER NOT NULL CHECK (recompensa >= 0),
    concluida_em TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (jogador_id, missao_id)                 -- uma missão paga uma única vez
  );

  CREATE TABLE IF NOT EXISTS lojas (
    id        TEXT PRIMARY KEY,                         -- mesmo id do mapa.json
    nome      TEXT NOT NULL,
    categoria TEXT NOT NULL,
    selo      TEXT NOT NULL,
    vendedor  TEXT NOT NULL,
    avatar    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS produtos (
    id        TEXT NOT NULL,
    loja_id   TEXT NOT NULL REFERENCES lojas(id),
    nome      TEXT NOT NULL,
    descricao TEXT NOT NULL,
    icone     TEXT NOT NULL,
    preco     INTEGER NOT NULL CHECK (preco > 0),
    estoque   INTEGER NOT NULL CHECK (estoque >= 0),
    PRIMARY KEY (loja_id, id)
  );
`)

// Executa `funcao` como UMA operação: ou tudo é gravado, ou nada.
// BEGIN IMMEDIATE trava a escrita desde o início, então duas compras
// simultâneas nunca leem o mesmo saldo ao mesmo tempo.
let emTransacao = false
export function transacao(funcao) {
  if (emTransacao) return funcao() // já dentro de uma transação: só executa
  emTransacao = true
  db.exec('BEGIN IMMEDIATE')
  try {
    const resultado = funcao()
    db.exec('COMMIT')
    return resultado
  } catch (erro) {
    db.exec('ROLLBACK') // qualquer falha desfaz tudo
    throw erro
  } finally {
    emTransacao = false
  }
}

// ---------------------------------------------------------------------------
// Evolução do esquema (controlada por PRAGMA user_version)
//   0 ou 1 = as 5 tabelas originais (bancos criados antes do controle contam como 1)
//   2      = compras, compra_itens, indicadores_vila, estado_lojas, índices e gatilhos
// Nenhuma migração apaga ou altera dados existentes.
// ---------------------------------------------------------------------------
const MIGRACOES = [
  {
    versao: 2,
    sql: `
      -- Cabeçalho da compra. O VALOR não é repetido aqui: vem de transacoes (via transacao_id).
      CREATE TABLE IF NOT EXISTS compras (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        jogador_id   TEXT NOT NULL REFERENCES jogador(id),
        loja_id      TEXT NOT NULL REFERENCES lojas(id),
        transacao_id INTEGER NOT NULL UNIQUE REFERENCES transacoes(id),
        criada_em    TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (id, loja_id)
      );

      -- Itens da compra, com o preço unitário efetivamente pago naquele momento.
      CREATE TABLE IF NOT EXISTS compra_itens (
        compra_id      INTEGER NOT NULL,
        loja_id        TEXT NOT NULL,
        produto_id     TEXT NOT NULL,
        quantidade     INTEGER NOT NULL CHECK (quantidade > 0),
        preco_unitario INTEGER NOT NULL CHECK (preco_unitario > 0),
        PRIMARY KEY (compra_id, produto_id),
        FOREIGN KEY (compra_id, loja_id) REFERENCES compras(id, loja_id),
        FOREIGN KEY (loja_id, produto_id) REFERENCES produtos(loja_id, id)
      );

      -- Contadores simulados da vila (valores inteiros, nunca negativos).
      CREATE TABLE IF NOT EXISTS indicadores_vila (
        chave         TEXT PRIMARY KEY,
        valor         INTEGER NOT NULL DEFAULT 0 CHECK (valor >= 0),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT OR IGNORE INTO indicadores_vila (chave, valor) VALUES
        ('compras_realizadas', 0), ('itens_vendidos', 0), ('mv_gastos_em_lojas', 0);
      -- Já começam coerentes com os dados que existem hoje:
      INSERT OR IGNORE INTO indicadores_vila (chave, valor)
        SELECT 'mv_emitidos', COALESCE(SUM(valor), 0) FROM transacoes WHERE tipo = 'emissao';
      INSERT OR IGNORE INTO indicadores_vila (chave, valor)
        SELECT 'missoes_concluidas', COUNT(*) FROM missoes_concluidas;

      -- Nível de evolução de cada loja (1 a 5). Separado de "lojas" para não mexer no cadastro.
      CREATE TABLE IF NOT EXISTS estado_lojas (
        loja_id       TEXT PRIMARY KEY REFERENCES lojas(id),
        nivel         INTEGER NOT NULL DEFAULT 1 CHECK (nivel BETWEEN 1 AND 5),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT OR IGNORE INTO estado_lojas (loja_id) SELECT id FROM lojas;
      CREATE TRIGGER IF NOT EXISTS lojas_estado_inicial AFTER INSERT ON lojas
      BEGIN
        INSERT OR IGNORE INTO estado_lojas (loja_id) VALUES (NEW.id);
      END;

      -- Indicadores atualizados DENTRO da mesma operação que grava a compra/emissão/missão.
      CREATE TRIGGER IF NOT EXISTS ind_compra AFTER INSERT ON compras
      BEGIN
        UPDATE indicadores_vila SET valor = valor + 1, atualizado_em = datetime('now')
          WHERE chave = 'compras_realizadas';
      END;
      CREATE TRIGGER IF NOT EXISTS ind_compra_item AFTER INSERT ON compra_itens
      BEGIN
        UPDATE indicadores_vila SET valor = valor + NEW.quantidade, atualizado_em = datetime('now')
          WHERE chave = 'itens_vendidos';
        UPDATE indicadores_vila
          SET valor = valor + NEW.quantidade * NEW.preco_unitario, atualizado_em = datetime('now')
          WHERE chave = 'mv_gastos_em_lojas';
      END;
      CREATE TRIGGER IF NOT EXISTS ind_emissao AFTER INSERT ON transacoes
      WHEN NEW.tipo = 'emissao'
      BEGIN
        UPDATE indicadores_vila SET valor = valor + NEW.valor, atualizado_em = datetime('now')
          WHERE chave = 'mv_emitidos';
      END;
      CREATE TRIGGER IF NOT EXISTS ind_missao AFTER INSERT ON missoes_concluidas
      BEGIN
        UPDATE indicadores_vila SET valor = valor + 1, atualizado_em = datetime('now')
          WHERE chave = 'missoes_concluidas';
      END;

      -- Histórico de compras é só de inclusão (preço pago nunca muda).
      CREATE TRIGGER IF NOT EXISTS compras_sem_alterar BEFORE UPDATE ON compras
      BEGIN SELECT RAISE(ABORT, 'Compras não podem ser alteradas.'); END;
      CREATE TRIGGER IF NOT EXISTS compras_sem_apagar BEFORE DELETE ON compras
      BEGIN SELECT RAISE(ABORT, 'Compras não podem ser apagadas.'); END;
      CREATE TRIGGER IF NOT EXISTS itens_sem_alterar BEFORE UPDATE ON compra_itens
      BEGIN SELECT RAISE(ABORT, 'Itens de compra não podem ser alterados.'); END;
      CREATE TRIGGER IF NOT EXISTS itens_sem_apagar BEFORE DELETE ON compra_itens
      BEGIN SELECT RAISE(ABORT, 'Itens de compra não podem ser apagados.'); END;

      -- Índices (produtos por loja já é coberto pela chave primária, então não há índice novo).
      CREATE INDEX IF NOT EXISTS idx_transacoes_jogador_recentes ON transacoes (jogador_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_compras_jogador ON compras (jogador_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_compras_loja ON compras (loja_id);
      CREATE INDEX IF NOT EXISTS idx_compra_itens_produto ON compra_itens (loja_id, produto_id);
    `,
  },
  {
    versao: 3,
    sql: `
      -- Missão aceita e ainda não concluída. Ao concluir, a linha é APAGADA (as de
      -- missoes_objetivos vão junto, por ON DELETE CASCADE); o histórico fica em missoes_concluidas.
      CREATE TABLE IF NOT EXISTS missoes_andamento (
        jogador_id   TEXT NOT NULL REFERENCES jogador(id),
        missao_id    TEXT NOT NULL CHECK (length(missao_id) BETWEEN 3 AND 64),
        compra_marco INTEGER NOT NULL DEFAULT 0 CHECK (compra_marco >= 0), -- maior compras.id no aceite (compras anteriores não contam)
        aceita_em    TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (jogador_id, missao_id)
      );

      -- Progresso de cada objetivo. O servidor é o único que escreve aqui.
      CREATE TABLE IF NOT EXISTS missoes_objetivos (
        jogador_id   TEXT NOT NULL,
        missao_id    TEXT NOT NULL,
        objetivo_id  TEXT NOT NULL CHECK (length(objetivo_id) BETWEEN 2 AND 64),
        progresso    INTEGER NOT NULL DEFAULT 0 CHECK (progresso >= 0),
        meta         INTEGER NOT NULL CHECK (meta >= 1),
        concluido_em TEXT,
        PRIMARY KEY (jogador_id, missao_id, objetivo_id),
        FOREIGN KEY (jogador_id, missao_id) REFERENCES missoes_andamento (jogador_id, missao_id) ON DELETE CASCADE,
        CHECK (progresso <= meta)
      );

      -- Registro de ações já contadas (coleta, interação, entrega): a mesma chave nunca conta duas vezes.
      CREATE TABLE IF NOT EXISTS missoes_eventos (
        jogador_id   TEXT NOT NULL REFERENCES jogador(id),
        chave_unica  TEXT NOT NULL CHECK (length(chave_unica) BETWEEN 8 AND 100),
        missao_id    TEXT NOT NULL,
        objetivo_id  TEXT NOT NULL,
        criado_em    TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (jogador_id, chave_unica)
      );
      CREATE INDEX IF NOT EXISTS idx_missoes_eventos_missao ON missoes_eventos (jogador_id, missao_id);
    `,
  },
  {
    versao: 4,
    sql: `
      -- Itens que o jogador carrega (o CATÁLOGO de itens vive no código do servidor, não aqui).
      CREATE TABLE IF NOT EXISTS inventario_jogador (
        jogador_id TEXT NOT NULL REFERENCES jogador(id),
        item_id    TEXT NOT NULL CHECK (length(item_id) BETWEEN 2 AND 64),
        quantidade INTEGER NOT NULL CHECK (quantidade >= 0),
        PRIMARY KEY (jogador_id, item_id)
      );

      -- Cada ponto de coleta do mundo rende UMA vez por jogador.
      CREATE TABLE IF NOT EXISTS coletas_jogador (
        jogador_id TEXT NOT NULL REFERENCES jogador(id),
        ponto_id   TEXT NOT NULL CHECK (length(ponto_id) BETWEEN 2 AND 64),
        item_id    TEXT NOT NULL,
        quantidade INTEGER NOT NULL CHECK (quantidade >= 1),
        coletado_em TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (jogador_id, ponto_id)
      );

      -- Livro-razão dos itens (só acrescenta): ganhos e consumos com motivo e chave única.
      CREATE TABLE IF NOT EXISTS movimentacoes_itens (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        jogador_id  TEXT NOT NULL REFERENCES jogador(id),
        item_id     TEXT NOT NULL,
        delta       INTEGER NOT NULL CHECK (delta <> 0),
        motivo      TEXT NOT NULL CHECK (motivo IN ('coleta','compra','entrega','recompensa','uso')),
        chave_unica TEXT NOT NULL CHECK (length(chave_unica) BETWEEN 8 AND 100),
        criado_em   TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (jogador_id, chave_unica)
      );
      CREATE INDEX IF NOT EXISTS idx_mov_itens_jogador ON movimentacoes_itens (jogador_id, id DESC);

      CREATE TRIGGER IF NOT EXISTS mov_itens_sem_alterar BEFORE UPDATE ON movimentacoes_itens
      BEGIN SELECT RAISE(ABORT, 'movimentacoes_itens é só de acrescentar'); END;
      CREATE TRIGGER IF NOT EXISTS mov_itens_sem_apagar BEFORE DELETE ON movimentacoes_itens
      BEGIN SELECT RAISE(ABORT, 'movimentacoes_itens é só de acrescentar'); END;
    `,
  },
  {
    versao: 5,
    sql: `
      -- Reputação NÃO é dinheiro: pontos separados, nunca viram MV.
      CREATE TABLE IF NOT EXISTS reputacao_jogador (
        jogador_id TEXT PRIMARY KEY REFERENCES jogador(id),
        pontos     INTEGER NOT NULL DEFAULT 0 CHECK (pontos >= 0)
      );

      -- Lojas liberadas por jogador (além das duas livres, definidas no código do servidor).
      CREATE TABLE IF NOT EXISTS lojas_liberadas (
        jogador_id  TEXT NOT NULL REFERENCES jogador(id),
        loja_id     TEXT NOT NULL REFERENCES lojas(id),
        missao_id   TEXT NOT NULL,
        liberada_em TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (jogador_id, loja_id)
      );

      -- Marcas do mundo por jogador (ex.: "a faixa da Feira do Pão está armada"). O cliente só desenha.
      CREATE TABLE IF NOT EXISTS mundo_jogador (
        jogador_id TEXT NOT NULL REFERENCES jogador(id),
        marca_id   TEXT NOT NULL CHECK (length(marca_id) BETWEEN 3 AND 64),
        missao_id  TEXT NOT NULL,
        criada_em  TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (jogador_id, marca_id)
      );
    `,
  },
]

function versaoDoEsquema() {
  return db.prepare('PRAGMA user_version').get().user_version
}

function migrar() {
  for (const m of MIGRACOES) {
    if (versaoDoEsquema() >= m.versao) continue
    // tabelas, gatilhos e a nova versão entram juntos, ou nada entra
    transacao(() => {
      db.exec(m.sql)
      const problemas = db.prepare('PRAGMA foreign_key_check').all()
      if (problemas.length > 0) {
        throw new Error(`Migração ${m.versao} cancelada: integridade violada.`)
      }
      db.exec(`PRAGMA user_version = ${m.versao}`)
    })
    console.log(`Banco atualizado para a versão ${m.versao}.`)
  }
}

migrar()