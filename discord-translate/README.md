# DiscordTranslate — plugin Kettu/Bunny/Vendetta

Port do plugin **translate** da extensão **Discord Toolkit** para o Discord
mobile (Kettu/BunnyCord/Bunny/Revenge/Vendetta).

## O que faz (v0.1.0)

- Você escreve em português e a mensagem é **enviada traduzida** (inglês por
  padrão), no estilo casual da extensão: minúsculas e sem ponto final.
- Gírias/abreviações (vc, tbm, pra, tô...) são expandidas antes de traduzir.
- Menções, emojis custom, links e código são protegidos e não são traduzidos.
- Começar a mensagem com `//` envia o texto original, sem traduzir.
- Comando `/traduzir texto idioma` traduz e envia (idioma opcional).
- Editar uma mensagem também traduz.
- Configurações no próprio plugin: ligar/desligar, minúsculas, ponto final,
  gírias e idioma de destino.

Usa o mesmo endpoint do Google Translate da extensão
(`clients5.google.com/translate_a/t`). Se a tradução falhar, a mensagem é
enviada no texto original.

Ainda não entrou nesta versão: o glossário completo da extensão
(`processor.json`), tradução automática das mensagens recebidas e o
copiloto local (127.0.0.1:8765).

## Como instalar

Plugin de Kettu/Bunny/Vendetta instala por **URL**: a pasta precisa estar
hospedada publicamente com `manifest.json` + `index.js`.

1. Suba esta pasta para um repositório no GitHub e ative o GitHub Pages.
2. No Discord mobile: **Configurações → Kettu → Plugins → +**
3. Cole a URL da pasta, ex.:
   `https://SEU_USUARIO.github.io/SEU_REPO/discord-translate/`
4. Ative o plugin e mande uma mensagem em português para testar.

## Arquivos

- `manifest.json` — nome, descrição, autores e arquivo principal.
- `index.js` — o plugin inteiro (formato Vendetta, roda no Kettu/Bunny).
