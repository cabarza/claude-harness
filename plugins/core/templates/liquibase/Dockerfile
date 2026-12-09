# Imagen one-shot de migraciones: corre antes del back en cada deploy (§29 P3).
# Liquibase 5.x Community (§28 U2). Fija por digest: @@LIQUIBASE_BASE@@@sha256:<digest>
FROM @@LIQUIBASE_BASE@@
# La distribución 5.x no trae el driver de PostgreSQL.
RUN lpm add postgresql --global
COPY changelog/ /liquibase/changelog/
ENV LIQUIBASE_COMMAND_CHANGELOG_FILE=changelog/db.changelog-master.yaml
# Liquibase 5.x ya no incluye el directorio de trabajo en el search path: sin esto no encuentra el changelog.
ENV LIQUIBASE_SEARCH_PATH=/liquibase
