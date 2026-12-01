# ANTEI Runner — worker-comfyui fork (ComfyUI v0.46.0 unified runtime).
# 包装官方 handler 下载模型（R2 / Civitai / HF）、直写 R2 成图，并安装随生成 PNG
# 输出文件证据的加载节点。
# 关键：不覆盖 CMD —— 继承官方 `CMD ["/start.sh"]`，ComfyUI 仍由 start.sh 后台启动，
# start.sh 末尾的 `python -u /handler.py` 于是跑我们的 wrapper。
#
# 统一底座（2026-11-29）：
# - final 与 qwen-evaluation 共用 runpod/worker-comfyui:5.10.0-base（CUDA 12.8）+
#   ComfyUI v0.46.0（原生支持 MOSS-Image、Qwen-Image 2.1、Krea 2、Z-Image、Anima）。
# - 安装 requirements.txt 时跳过 torch/torchvision/torchaudio，保留 base 镜像里已验证的
#   CUDA 12.8 PyTorch（避免拉成 cu130）。
FROM runpod/worker-comfyui:5.10.0-base AS runtime

ARG COMFYUI_COMMIT=a277b5bf213e8a44fa34817b7770b54f86ef4cea
RUN git -C /comfyui fetch --depth 1 origin ${COMFYUI_COMMIT} \
    && git -C /comfyui checkout --detach ${COMFYUI_COMMIT} \
    && grep -vE '^(torch|torchvision|torchaudio)([<>=!~ ]|$)' /comfyui/requirements.txt > /tmp/comfy-reqs.txt \
    && uv pip install --python "$(which python)" -r /tmp/comfy-reqs.txt onnxruntime \
    && rm -f /tmp/comfy-reqs.txt

# 保留官方 handler，再把 wrapper 放到官方入口路径。
RUN mv /handler.py /handler_base.py
RUN grep -q -- '--disable-metadata' /start.sh \
    && sed -i 's/ --disable-metadata//g' /start.sh \
    && ! grep -q -- '--disable-metadata' /start.sh
# rp_handler imports sibling modules at import time — copy them next to /handler.py.
COPY rp_handler.py /handler.py
COPY runner_payload.py /runner_payload.py
COPY comfy_models.py /comfy_models.py
COPY cache_policy.py /cache_policy.py
COPY cache_manifest.py /cache_manifest.py
COPY model_evidence.py /comfyui/custom_nodes/pixelvault_model_evidence/__init__.py
COPY face_detailer.py /comfyui/custom_nodes/pixelvault_face_detailer/__init__.py

RUN cd /comfyui && timeout 300 python main.py --quick-test-for-ci --cpu

FROM runtime AS qwen-evaluation
COPY qwen_workflow.py /qwen_workflow.py
RUN python /qwen_workflow.py --download-models /comfyui/models

FROM runtime AS final

# 不设 CMD / ENTRYPOINT —— 继承官方 `CMD ["/start.sh"]`。
