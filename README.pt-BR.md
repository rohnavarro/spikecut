# spikecut

**Acha os momentos de uma live que valem um corte e já entrega o clipe vertical.** Funciona com vídeo gravado ou com o canal ao vivo.

[English](README.md)

![À esquerda, uma live de jogo inventada e o gráfico do chat; à direita, o clipe vertical que o spikecut fez a partir do pico](docs/demo.gif)

*Tudo nessa imagem é sintético, e o clipe da direita é saída real, com o detector no padrão. Para refazer: `python3 docs/demo/make.py`.*

Uma live de seis horas tem uns cinco minutos que alguém compartilharia. O spikecut fica atento a eles: o chat caindo na risada, o áudio subindo de repente, o streamer soltando um "meu deus". Quando vários desses sinais batem, ele corta o momento com a preparação junto, enquadra em 9:16, põe legenda palavra por palavra e título, e deixa o clipe numa pasta.

Roda em CPU comum. Sem conta, chave de API ou banco de dados.

## Começando

Você precisa de Docker, ou de Node 24+ e ffmpeg (com libass, que quase todas as versões trazem).

```sh
git clone https://github.com/rohnavarro/spikecut && cd spikecut

# sem vídeo à mão? gere um sintético: 3 min, com um barulho alto em 2:30
scripts/synthetic.sh video.mp4 180 150

node bin/spikecut.ts run video.mp4 --title "espera só"
```

```
m153  130.0-170.0 s  score 1  [loud z=20.1]  file: data/outbox/2026-…_video_m153
```

A pasta indicada tem o `video.mp4` (1080x1920) e o `post.json` (título, tempos, nota e por que foi escolhido).

Com Docker é a mesma coisa:

```sh
docker compose run --rm spikecut run video.mp4 --title "espera só"
```

`spikecut find video.mp4` só lista os momentos, em JSON, sem renderizar.

## Para acertar mais: chat e fala

Só com o volume, ele acha grito. O chat e a fala acham o resto.

**Chat.** Um JSON por linha, com `t` em milissegundos desde o começo do vídeo:

```json
{"t": 151200, "user": "alguem", "text": "KKKKKKK"}
```

**Transcrição.** Dá a legenda, e as reações faladas também viram sinal. A imagem Docker já vem pronta; fora dela, `pip install "faster-whisper<2" "av<17"`.

```sh
WHISPER_LANGUAGE=pt python3 scripts/transcribe.py video.mp4 > words.json
node bin/spikecut.ts run video.mp4 --chat chat.jsonl --words words.json
```

Para ter legenda sem transcrever horas de vídeo, não passe `--words` e preencha `transcribe.command` na configuração. Só os momentos escolhidos são transcritos.

## Canais ao vivo

```sh
cp config.example.json config.json   # coloque os seus canais
docker compose up -d
```

| Campo | O que é |
|---|---|
| `name` | Nome da pasta dos clipes desse canal |
| `source` | Qualquer endereço que o [streamlink](https://streamlink.github.io) abra (Twitch, YouTube e muitos outros), ou um arquivo local para ensaiar |
| `twitchChat` | Canal da Twitch cujo chat será lido. Anônimo, só leitura. Opcional |
| `quality` | Qualidade no streamlink. Padrão: `best` |

O spikecut espera o canal entrar ao vivo, guarda os últimos 20 minutos em disco e corta cada momento uns 40 segundos depois que ele acaba. Esse buffer ocupa por volta de 1 GB por canal em 1080p.

Fora do Docker, `pip install streamlink` e rode `node bin/spikecut.ts watch`.

## Enquadramento

`fit` (padrão) mostra o quadro inteiro sobre uma cópia desfocada dele. `stack` põe a webcam em cima e o jogo embaixo, como na imagem lá do topo. Diga onde está o rosto, em frações do quadro:

```json
"render": {
  "layout": "stack",
  "webcam":   { "x": 0.74, "y": 0.04, "w": 0.23, "h": 0.32 },
  "gameplay": { "x": 0.05, "y": 0,    "w": 0.60, "h": 1 }
}
```

`render.font` aceita o nome de qualquer fonte instalada.

## Como ele decide

Tudo é contado em janelas de 5 segundos e comparado com **a última hora daquela mesma live**, com um z-score baseado na mediana. Um chat de dez pessoas e um de dez mil seguem a mesma regra.

| Sinal | Dispara quando | Abre um corte sozinho? |
|---|---|---|
| Risada | Onda de "kkkk", "haha", "lol", "jajaja" ou emotes de riso por 10 s ou mais | Sim |
| Volume do áudio | O som sobe uns 8 dB acima do normal | Sim |
| Fala | Frases de reação se acumulam (`lexicon`) | Sim |
| Empolgação | "vamo", "gg", "absurdo" no chat | Só com `"hype": 1` |
| Movimento do chat | Bem mais mensagens que o normal | Não, só reforça outro sinal |

O sinal mais forte define a nota, e cada um que concorda soma. O corte começa 20 segundos antes da reação, porque piada sem preparação é só barulho. Momentos próximos são unidos.

**Não saiu nada?** Os dois primeiros minutos servem só para aprender o que é normal. Em vídeos curtos, diminua `detector.warmupWindows` (24 janelas = 2 minutos). Se as escolhas estiverem fracas, aumente `clips.minScore`. Todos os limites, com o motivo de cada um, estão em [`src/fusion.ts`](src/fusion.ts), e qualquer um pode ser trocado em `detector`.

O vocabulário de fala vem em inglês. Para português, comece com:

```json
"lexicon": ["meu deus", "não acredito", "que isso", "caramba", "olha isso", "mentira"]
```

## Coloque um juiz

Os sinais dizem que *algo aconteceu*, não que *ficou bom*. `judge.command` é qualquer comando que recebe o clipe e o `moment.json`, e imprime uma nota de 0 a 1 e, se quiser, um título:

```json
"judge": { "command": "python3 meu_juiz.py", "minScore": 0.5 }
```

```json
{"score": 0.82, "title": "ele não viu chegando"}
```

Clipe abaixo de `minScore` não vai para a saída. Um modelo que enxerga vídeo funciona bem aqui, e um script que pergunta para você também.

## Publicação

Os clipes prontos ficam em `data/outbox`, uma pasta para cada. O spikecut não posta em rede social. Para mandar os clipes a algum lugar, implemente `Publisher` em [`src/publish.ts`](src/publish.ts) (um método só) e registre em `PUBLISHERS`, usando a API oficial da plataforma.

Corte só lives suas ou que você tenha permissão para usar, e respeite as regras da plataforma.

## Bom saber

- Os arquivos em `data/clips` e `data/outbox` nunca são apagados sozinhos.
- O chat ao vivo embutido é só o da Twitch. Em outros sites, a detecção ao vivo usa o volume do áudio.
- Ao vivo, a fala vira legenda, mas não entra na detecção.
- Os comandos de `judge` e `transcribe` rodam no seu terminal. Trate o `config.json` como código.
- As risadas já cobrem português, inglês e espanhol. Acrescente as suas palavras em `chatWords` e `lexicon`.

## Notas de projeto

Vieram de rodar uma versão particular, bem maior, em lives de verdade:

- **Relativo ganha de absoluto.** Um limite fixo de "50 mensagens" está errado para todos os canais, menos um.
- **Movimento do chat julga mal.** Sorteio, raid e enquete também fazem o chat disparar. Momentos abertos por risada foram aproveitados muito mais, então o movimento só reforça.
- **Uma barra só é ruído.** Piada boa mantém o chat rindo por três janelas ou mais.
- **Corte com folga.** A maioria dos clipes ruins era um momento bom que começou tarde demais.
- **O buffer ao vivo é copiado, não recodificado.** Capturar quase não gasta CPU, e o encoder só trabalha no que foi escolhido.
- **A legenda acompanha a voz.** O texto some 150 ms depois da palavra. Legenda parada no silêncio parece defeito.

## Desenvolvimento

```sh
npm test   # precisa do ffmpeg; leva cerca de um minuto, porque toca uma "live" em tempo real
```

Não há etapa de build nem dependência do npm: o Node roda o TypeScript direto.

## Licença

[MIT](LICENSE). ffmpeg, streamlink e faster-whisper são programas à parte, com licenças próprias.
