FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir "streamlink>=7,<9" "faster-whisper>=1.1,<2" "av<17"
ENV PATH=/opt/venv/bin:$PATH
COPY package.json /app/
COPY bin /app/bin
COPY src /app/src
COPY scripts /app/scripts
# Your folder is mounted here: videos, config.json and data/ are relative to it
WORKDIR /work
USER node
ENTRYPOINT ["node", "/app/bin/spikecut.ts"]
CMD ["watch"]
