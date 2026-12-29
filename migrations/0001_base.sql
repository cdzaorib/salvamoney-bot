-- A tabela que o bot usa desde a saída do Firebase: o banco inteiro em um documento só.
-- Quem já tem a tabela não muda nada; um banco novo passa a tê-la.
CREATE TABLE IF NOT EXISTS salvamoney_rtdb (
  id smallint PRIMARY KEY CHECK (id = 1),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object')
);
