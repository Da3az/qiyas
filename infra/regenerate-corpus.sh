#!/usr/bin/env bash
# Regenerate the committed corpus inside the digest-pinned container.
#
# This is not part of an eval run. Regenerating changes the corpus hash, which
# invalidates every published number measured against the previous corpus.
# Run it deliberately, then re-run the affected rows.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
image_tag="qiyas-corpus-regen:local"
out_dir="${repo_root}/packages/harness/corpus"

cd "$repo_root"

echo "building the pinned regeneration image..."
docker build -f infra/corpus-regen.Dockerfile -t "$image_tag" .

echo "generating..."
container_id="$(docker create "$image_tag")"
trap 'docker rm -f "$container_id" >/dev/null 2>&1 || true' EXIT
docker start -a "$container_id"

echo "copying the corpus out of the container..."
rm -rf "${out_dir}/documents" "${out_dir}/images" "${out_dir}/manifest.json"
docker cp "${container_id}:/repo/packages/harness/corpus/documents" "${out_dir}/documents"
docker cp "${container_id}:/repo/packages/harness/corpus/images" "${out_dir}/images"
docker cp "${container_id}:/repo/packages/harness/corpus/manifest.json" "${out_dir}/manifest.json"

echo
echo "done. Review the diff: a changed corpusHash means every published number"
echo "measured against the previous corpus needs re-running."
git -C "$repo_root" status --short -- packages/harness/corpus | head -20
