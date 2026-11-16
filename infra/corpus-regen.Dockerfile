# The canonical environment for regenerating the corpus.
#
# A seed fixes the generated JSON but not the rendered pixels: those depend on
# the Chromium build, the font binaries, HarfBuzz and fontconfig. So the clean
# renders are committed rather than regenerated, and regeneration happens here,
# in an image pinned by digest.
#
# The digest is the amd64 manifest, not the multi-architecture index, on
# purpose. Pinning the index would still let the same tag resolve to a
# different architecture's build, and text rasterisation is not guaranteed
# identical across architectures — which is the one property this image exists
# to provide.
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:766137e2d9caad4744187e53cdc89320ba6f2eb57cff097374020944b44dd0a9

# Font packages are installed by name rather than pinned by version here, and
# that is deliberate rather than sloppy. A pinned `fonts-noto-core=1.2.3` is
# only as good as the last time someone checked that the package still contains
# the face, under that name, on this distribution. What actually matters is the
# glyph outlines, so the generator hashes the resolved font *files* and records
# them in the corpus manifest. The assertion below fails the build if any face
# does not resolve, and `toolchainDifferences()` reports a changed font binary
# against the committed manifest.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      fontconfig \
      fonts-noto-core \
      fonts-liberation2 \
      fonts-dejavu-core \
 && fc-cache -f \
 && rm -rf /var/lib/apt/lists/*

# Fail at build time if a face is missing, rather than at render time with
# missing-glyph boxes and no error.
RUN set -eu; \
    for family in "Noto Naskh Arabic" "Noto Sans Arabic" "Noto Kufi Arabic" \
                  "Noto Sans" "Liberation Sans" "DejaVu Sans"; do \
      resolved="$(fc-match --format '%{family}' "$family")"; \
      case ",$resolved," in \
        *",$family,"*) echo "ok   $family -> $resolved" ;; \
        *) echo "FAIL $family resolved to $resolved" >&2; exit 1 ;; \
      esac; \
    done

ENV PNPM_HOME=/usr/local/share/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install -g pnpm@12.21.0

WORKDIR /repo
COPY . /repo
RUN pnpm install --frozen-lockfile

# The image already carries a Chromium build; using it keeps the rendered bytes
# tied to the pinned digest rather than to whatever a later download produces.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

CMD ["node", "packages/harness/src/cli/generate-corpus.ts"]
