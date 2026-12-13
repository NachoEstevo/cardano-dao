FROM postgres:16.16-alpine@sha256:1d5b02d3a9941fbd52437db4107f8c52d6297dac553ca1e5c299ebb3756b4857
ENV POSTGRES_DB=cardo PGDATA=/var/lib/postgresql/data/pgdata POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256
COPY 001_cards.sql /opt/cardo/accounts.sql
COPY initialize.sql /docker-entrypoint-initdb.d/001-init.sql
CMD ["postgres","-c","listen_addresses=*","-c","log_statement=none","-c","log_min_error_statement=panic","-c","password_encryption=scram-sha-256"]
