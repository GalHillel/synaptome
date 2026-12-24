import hashlib
import os
import shutil
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic

SOURCE = {
    "model.onnx": "96d8cc6199e96357b21b2fb12f6d7ffd2d4abc7b182fe94b5468fbd6dc819af7",
    "tokenizer.json": "8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392",
    "tokenizer_config.json": "2ee40d1066ac855e1ea38ac422dbe1f3ddf84c9d415e79272adce569668f3de4",
}
PACK = {
    "model.onnx": "5f9d863ac2e7984a15771e5be6309f86e1e6a0afe2a3b905d87d435afc8c272b",
    "table.bin": "c252fd5185f7cb198e05098daa2ed9a79b4b4447de17bdedd6c190f2d5d3031f",
}
BLOCK = 32


def check(folder, expected):
    for name, sha256 in expected.items():
        with open(os.path.join(folder, name), "rb") as file:
            found = hashlib.sha256(file.read()).hexdigest()
        if found != sha256:
            sys.exit(f"{name} does not match its pinned checksum (found {found})")


def without_table(model):
    graph = model.graph
    table = max(graph.initializer, key=lambda item: int(np.prod(item.dims)))
    readers = [node for node in graph.node if table.name in node.input]
    if len(readers) != 1 or readers[0].op_type != "Gather":
        sys.exit("the word table is read in an unexpected way")
    values = numpy_helper.to_array(table).astype(np.float32)
    graph.node.remove(readers[0])
    graph.initializer.remove(table)
    graph.input.append(helper.make_tensor_value_info(readers[0].output[0], TensorProto.FLOAT, ["batch", "sequence", values.shape[1]]))
    used = {name for node in graph.node for name in node.input}
    for item in [item for item in graph.input if item.name not in used]:
        graph.input.remove(item)
    return values


def packed(values):
    count, dimensions = values.shape
    blocks = values.reshape(count, dimensions // BLOCK, BLOCK)
    largest = np.abs(blocks).max(2, keepdims=True)
    lowest = np.full(largest.shape, np.inf)
    scale = np.ones(largest.shape, np.float32)
    for share in np.linspace(0.5, 1, 11):
        step = np.maximum(largest * share, 1e-12) / 7
        error = ((np.clip(np.rint(blocks / step), -8, 7) * step - blocks) ** 2).sum(2, keepdims=True)
        better = error < lowest
        lowest[better] = error[better]
        scale[better] = step[better]
    steps = (np.clip(np.rint(blocks / scale), -8, 7) + 8).astype(np.uint8).reshape(count, dimensions)
    pairs = steps[:, 0::2] | (steps[:, 1::2] << 4)
    scales = scale.reshape(count, -1).astype(np.float16).view(np.uint8).reshape(count, -1)
    return np.concatenate([pairs, scales], 1)


if len(sys.argv) != 3:
    sys.exit("usage: encoder-pack.py <folder with the model files> <target folder>")
source, target = sys.argv[1:]
check(source, SOURCE)
os.makedirs(target, exist_ok=True)
model = onnx.load(os.path.join(source, "model.onnx"))
packed(without_table(model)).tofile(os.path.join(target, "table.bin"))
whole = os.path.join(target, "whole.onnx")
onnx.save(model, whole)
quantize_dynamic(whole, os.path.join(target, "model.onnx"), weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=["MatMul", "Gemm", "Gather"])
os.remove(whole)
for name in ("tokenizer.json", "tokenizer_config.json"):
    shutil.copyfile(os.path.join(source, name), os.path.join(target, name))
check(target, PACK)
print("the pack matches its checksums")
