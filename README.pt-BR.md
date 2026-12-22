<p align="center"><img src="docs/banner.svg" alt="spikecut" width="100%"></p>

<p align="center"><b>Toda live tem uns cinco minutos bons. O spikecut acha esses minutos e já entrega o clipe vertical.</b></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ff6b4a?style=flat-square&labelColor=12121c" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-24%2B-5fd4b1?style=flat-square&labelColor=12121c" alt="Node 24+">
  <img src="https://img.shields.io/badge/npm%20dependencies-0-ffe600?style=flat-square&labelColor=12121c" alt="0 npm dependencies">
</p>

<p align="center"><a href="#começando">Começando</a> · <a href="#canais-ao-vivo">Canais ao vivo</a> · <a href="#como-ele-decide">Como ele decide</a> · <a href="#o-que-foi-testado">O que foi testado</a> · <a href="README.md">English</a></p>

![À esquerda, uma live de jogo inventada e o gráfico do chat; à direita, o clipe vertical que o spikecut fez a partir do pico](docs/demo.gif)

<p align="center"><sub>Tudo aqui é sintético, e o clipe da direita é saída real, com o detector no padrão. Para refazer: <code>python3 docs/demo/make.py</code>.</sub></p>

Funciona com vídeo gravado ou com o canal ao vivo. O spikecut fica atento ao chat caindo na risada, ao áudio subindo de repente, ao streamer soltando um "meu deus". Quando algo dispara, sai um clipe com:

- **a preparação junto**, começando 20 segundos antes da reação
- **corte no começo e no fim da frase**, quando há transcrição
- **enquadramento 9:16**, com o quadro inteiro ou a webcam em cima do jogo
- **legenda palavra por palavra** e título

Roda em CPU comum. Sem conta, chave de API ou banco de dados.

> [!NOTE]
> Funciona melhor com chat movimentado e que ri bastante. Com chat parado, espere poucos clipes ou nenhum. Os números, bons e ruins, estão em [O que foi testado](#o-que-foi-testado).

## Como funciona

```mermaid
flowchart LR
  V["Vídeo ou canal ao vivo"] --> L["Volume"]
  V --> C["Chat"]
  V --> S["Fala"]
  L & C & S --> D{"Pico?"}
  D -->|sim| K["Corte no limite da frase"] --> R["9:16, legenda, título"] --> J["Seu juiz, opcional"] --> O["data/outbox"]
  O ~~~ Z["&emsp;&emsp;&emsp;&emsp;&emsp;&emsp;"]
  style Z fill:none,stroke:none
```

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

O modelo padrão, `turbo`, baixa 1,6 GB uma vez e usa de 2 a 3,5 GB de RAM enquanto roda. Com `WHISPER_MODEL=small` basta cerca de 1 GB, mas em cima do som do jogo ele inventou frases inteiras nos nossos testes em português. Para live brasileira, use `WHISPER_LANGUAGE=pt`.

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

O spikecut espera o canal entrar ao vivo, guarda os últimos 20 minutos em disco e corta cada momento uns 40 segundos depois que ele acaba. Esse buffer ocupa cerca de 500 MB por canal em 720p e 1 GB em 1080p.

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

Tudo é contado em janelas de 5 segundos e comparado com **a última hora daquela mesma live**, com um z-score baseado na mediana. Um chat de centenas de pessoas e um de milhares seguem a mesma regra. Chat muito pequeno raramente dispara: um pico de risada precisa de pelo menos 5 mensagens rindo na mesma janela.

| Sinal | Dispara quando | Abre um corte sozinho? |
|---|---|---|
| Risada | Rajada de "kkk", "haha", "lol", "jajaja" ou emotes de riso em duas janelas ou mais | Sim |
| Volume do áudio | O som sobe uns 8 dB acima do normal | Sim |
| Fala | Frases de reação se acumulam (`lexicon`) | Sim |
| Empolgação | "vamo", "gg", "absurdo" no chat | Só com `"hype": 1` |
| Movimento do chat | Bem mais mensagens que o normal | Não, só reforça outro sinal |

O sinal mais forte define a nota, e cada um que concorda soma. O corte começa 20 segundos antes da reação, porque piada sem preparação é só barulho. Momentos próximos são unidos. Com transcrição, os dois cortes ainda andam até 8 segundos para cair no começo ou no fim de uma frase.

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

## O que foi testado

Em dezembro de 2026, com lives brasileiras de verdade. Os números são pequenos: leia como primeira impressão, não como benchmark.

**Qualidade.** Dois trechos de 30 minutos de lives gravadas da Twitch, em 480p, com o chat original: uma de GTA (1.418 mensagens) e uma de react (2.786 mensagens). Os clipes foram avaliados por quadros, transcrição e chat, não assistindo com som nem com público.

| | Clipes | Valem a pena | Observação |
|---|---|---|---|
| Live de GTA | 3 | 2 | No que não serve, o chat ria de uma piada dele mesmo |
| Live de react | 5 | 5 | Dois são partes vizinhas da mesma brincadeira |

**Ao vivo.** Duas lives reais de manhã, uma por uns 20 minutos (fora do Docker, com um pequeno substituto do streamlink) e outra por 24 minutos com o Docker como descrito acima. A captura e o chat ficaram conectados e a memória ficou estável, mas **nenhuma gerou clipe**. Os dois chats eram parados: o mais ativo tinha umas 25 mensagens por minuto e nunca passou de 4 risadas em 5 segundos, e o detector pede 5. Ou seja, cortar um clipe durante uma live real só foi testado com um vídeo sintético tocado em tempo real.

<details>
<summary><b>Momentos perdidos, legenda e consumo</b></summary>

- Dos cinco maiores picos que ele pulou em cada live, dois no total eram bons momentos. Nos dois, o chat riu por menos de 10 segundos.
- Nenhum clipe começou ou terminou no meio de uma frase, pela transcrição.
- A legenda em português dá para ler, mas nomes, gírias e palavras debaixo do som do jogo ainda saem errados. Leia antes de postar.

**Consumo.** Em 4 núcleos de um servidor doméstico ocupado, capturar um canal em 720p60 usou cerca de 2% de um núcleo e 100 MB de RAM. Depois, cada clipe levou uns 90 segundos para transcrever e renderizar, com os 2 a 3,5 GB de RAM citados acima enquanto o modelo roda.

</details>

**Não testado.** Sessões com mais de 30 minutos, vários canais movimentados ao mesmo tempo, macOS e Windows.

## Bom saber

- É um primeiro corte, não um editor. Espere clipes de 35 a 80 segundos, que uma pessoa ainda escolhe e apara.
- Quem faz funcionar é o chat. Em todas as lives reais, o volume sozinho não abriu nenhum corte: o streamer fala num nível constante por cima do jogo.
- Com chat parado (menos de umas 30 mensagens por minuto), espere poucos clipes ou nenhum.
- `fit` deixa a webcam minúscula no celular. Na maioria das lives, vale configurar o `stack` uma vez por canal.
- O chat ao vivo não é salvo. Para rodar de novo uma gravação com o chat, você precisa do seu próprio registro.
- Os arquivos em `data/clips` e `data/outbox` nunca são apagados sozinhos.
- O chat ao vivo embutido é só o da Twitch. Em outros sites, a detecção ao vivo usa o volume do áudio.
- Ao vivo, a fala vira legenda, mas não entra na detecção.
- Os comandos de `judge` e `transcribe` rodam no seu terminal. Trate o `config.json` como código.
- As risadas já cobrem português, inglês e espanhol. Acrescente as suas palavras em `chatWords` e `lexicon`.

## O que aprendemos

Vieram de rodar uma versão particular, bem maior, em lives de verdade:

- **Relativo ganha de absoluto.** Um limite fixo de "50 mensagens" está errado para todos os canais, menos um.
- **Movimento do chat julga mal.** Sorteio, raid e enquete também fazem o chat disparar. Momentos abertos por risada foram aproveitados muito mais, então o movimento só reforça.
- **Uma janela é ruído, duas são risada.** Exigir três jogava fora os melhores sustos e mortes, que são curtos.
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
