#!/bin/sh
set -eu
target=$1
work=$(mktemp -d)
python3 -m venv "$work/python"
"$work/python/bin/pip" install -q --require-hashes --only-binary=:all: -r scripts/proof/encoder-tools.txt
for file in onnx/model.onnx tokenizer.json tokenizer_config.json; do
  curl -fsSL --retry 3 -o "$work/${file#onnx/}" "$ENCODER_URL/$file"
done
"$work/python/bin/python" scripts/encoder-pack.py "$work" "$target"
rm -r "$work"
