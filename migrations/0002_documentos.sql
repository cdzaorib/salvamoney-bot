-- O mesmo conteúdo da linha única, dividido: uma linha por conta, por sessão, por vínculo.
-- Esta migração só cria a estrutura. Os dados continuam onde estão até alguém rodar
-- "npm run db:layout -- dividir --aplicar" (ver docs/banco-de-dados.md).

CREATE TABLE sm_documents (
  -- O caminho do documento, como "grupos/SALVAMONEY/usuarios/123456". A ordenação "C" (byte a byte)
  -- deixa a busca por tudo o que está abaixo de um caminho usar o índice da chave primária.
  path text COLLATE "C" PRIMARY KEY,
  -- A conta dona do documento, quando ele é de uma pessoa só.
  owner text,
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sm_documents_path_valido CHECK (path <> '' AND path !~ '^/|/$|//'),
  CONSTRAINT sm_documents_payload_presente CHECK (jsonb_typeof(payload) <> 'null')
);

CREATE INDEX sm_documents_owner_idx ON sm_documents (owner) WHERE owner IS NOT NULL;

-- Em qual dos dois formatos os dados valem agora. É o banco que diz, não uma variável de ambiente:
-- assim o bot nunca sobe lendo o formato errado.
CREATE TABLE sm_storage_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  layout text NOT NULL CHECK (layout IN ('single', 'documents')),
  changed_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sm_storage_state (id, layout) VALUES (1, 'single');

-- Cópia da linha única feita antes de qualquer operação que a substitua.
CREATE TABLE salvamoney_rtdb_backup (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  taken_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL,
  payload jsonb NOT NULL
);

-- Trava entre os formatos: quem tentar gravar no formato que não vale mais recebe um erro, em vez
-- de gravar em um lugar que ninguém lê. O código SM001 faz o bot trocar de formato sozinho.
CREATE FUNCTION sm_guard_layout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT layout FROM sm_storage_state WHERE id = 1) IS DISTINCT FROM TG_ARGV[0] THEN
    RAISE EXCEPTION 'os dados estao no outro formato de armazenamento' USING ERRCODE = 'SM001';
  END IF;

  RETURN NULL;
END
$$;

CREATE TRIGGER sm_documents_layout BEFORE INSERT OR UPDATE OR DELETE ON sm_documents
  FOR EACH STATEMENT EXECUTE FUNCTION sm_guard_layout('documents');

CREATE TRIGGER salvamoney_rtdb_layout BEFORE INSERT OR UPDATE OR DELETE ON salvamoney_rtdb
  FOR EACH STATEMENT EXECUTE FUNCTION sm_guard_layout('single');
