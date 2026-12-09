# Imagen one-shot de migraciones: corre antes del back en cada deploy (§29 P3).
# Liquibase 5.x Community (§28 U2). Fija por digest: @@LIQUIBASE_BASE@@@sha256:<digest>
# Verificar en E03: si la distribución 5.x no trae el driver de PostgreSQL, instalarlo con `lpm add postgresql --global`.
FROM @@LIQUIBASE_BASE@@
COPY changelog/ /liquibase/changelog/
ENV LIQUIBASE_COMMAND_CHANGELOG_FILE=changelog/db.changelog-master.yaml
