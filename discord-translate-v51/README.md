# DiscordTranslate — plugin Kettu/Bunny/Vendetta

Port do plugin **translate** da extensão **Discord Toolkit** para o Discord
mobile (Kettu/BunnyCord/Bunny/Revenge/Vendetta).

## O que faz (v0.5.1)

Somente duas funções manuais, a pedido do Lucas:

- **Botão "Traduzir mensagem"**: segure uma mensagem e toque no botão para
  ver a tradução como mensagem efêmera (só você vê). Outro idioma vira
  português; português vira inglês.
- **Comando `/traduzir texto [idioma]`**: traduz (inglês por padrão, estilo
  casual: minúsculas e sem ponto final) e envia como mensagem sua.

Nada de tradução automática: o plugin não mexe no envio nem no recebimento
de mensagens. Mensagem normal envia normal. Gírias (vc, tbm, pra, tô...)
são expandidas antes de traduzir, e menções, emojis custom, links e código
são protegidos. Nas configurações só fica o idioma de destino do comando.

Usa o mesmo endpoint do Google Translate da extensão
(`clients5.google.com/translate_a/t`).

## Como instalar

1. No Discord mobile: **Configurações → Kettu → Plugins → +**
2. Cole a URL da pasta:
   `https://raw.githubusercontent.com/fqfv/discord-toolkit-bunny/main/discord-translate-v51/`
3. Ative e confira o aviso "DiscordTranslate v0.5.1".

## Arquivos

- `manifest.json` — nome, descrição, autores e arquivo principal.
- `index.js` — o plugin inteiro (formato Vendetta, roda no Kettu/Bunny).
