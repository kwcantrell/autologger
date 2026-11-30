# Postgres with pgvector, on the same Alpine base as before (switching the base OS would change
# text collation and need a reindex). pgvector stores the transcript-window and comment
# embeddings that moments.search ranks by meaning.
FROM postgres:17-alpine
ARG PGVECTOR_VERSION=0.8.1
RUN apk add --no-cache --virtual .build-deps git build-base \
  && git clone --branch "v${PGVECTOR_VERSION}" --depth 1 https://github.com/pgvector/pgvector.git /tmp/pgvector \
  && cd /tmp/pgvector \
  # Portable build (no -march=native) and no LLVM bitcode for JIT (the image's clang is not installed).
  && make OPTFLAGS="" with_llvm=no \
  && make OPTFLAGS="" with_llvm=no install \
  && cd / && rm -rf /tmp/pgvector && apk del .build-deps
