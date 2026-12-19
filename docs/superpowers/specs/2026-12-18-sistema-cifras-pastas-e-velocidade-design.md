# Design — Cifras por pasta, busca completa e visualizador rápido

Data: 2026-12-18

## Intenção e motivo

O usuário mantém as cifras no cartão SD do tablet, organizadas em pastas. O app atual
funciona, mas não atende bem ao uso real:

- abre uma cifra e troca de música devagar, com "Carregando…" perceptível;
- o editor de anotações do app é limitado e o que é escrito ali não aparece no
  repertório exportado;
- os repertórios são listas internas descoladas da estrutura de pastas do cartão;
- abrir e exportar deveria ser imediato.

A mudança proposta troca o modelo de dados: **a pasta do cartão SD passa a ser o
repertório**. Cada pasta/subpasta é um repertório. O app vira um navegador de pastas
rápido com busca completa, e para anotar o usuário usa o Samsung Notes, que tem mais
recursos de edição.

## Objetivos

1. Navegar pelas pastas do cartão como se fossem repertórios; entrar numa pasta mostra
   suas cifras na ordem dos nomes, e subpastas são sub-repertórios.
2. Abrir uma cifra e trocar de música sem espera perceptível.
3. Manter **busca completa em todas as cifras**: nome, artista, tom, etiqueta e texto
   das páginas de PDFs/DOCX.
4. O índice é reatualizado em segundo plano cada vez que o usuário entra; a busca
   continua usando o índice anterior até o novo ficar pronto.
5. Exportar rápido: zip da pasta (e PDF único) a partir dos arquivos reais do cartão.
6. Anotações são feitas **somente no Samsung Notes**, no próprio arquivo da pasta;
   por isso entram no export sem conversão.
7. Continuar funcionando offline, como PWA instalável.

## Não-objetivos

- Transposição de tom.
- OCR de anotações manuscritas (o texto pesquisável vem só de PDFs/DOCX com texto).
- Sincronização com nuvem (OneDrive/Dropbox).
- Edição de PDF dentro do app.

## Anti-objetivos (o que seria falha mesmo funcionando)

- O app voltar a varrer o cartão inteiro na abertura e a buscar ficar presa a isso.
- O app regravar um PDF por conta própria.
- Perder a busca por texto dentro das cifras.
- A troca de música mostrar "Carregando…" de novo.
- O usuário precisar reimportar a cifra para a anotação aparecer na biblioteca/export.

## Restrições

- É um PWA sem build; pdf.js, pdf-lib, JSZip e mammoth são servidos localmente.
- Mapeamento de pasta usa a File System Access API (`showDirectoryPicker`),
  disponível no Chrome/Edge Android. Sem ela (Safari), o app importa cópias para o
  armazenamento interno.
- Memória do tablet é limitada: no máximo três PDFs decodificados por vez.
- O navegador não consegue abrir o Samsung Notes apontando diretamente para um
  arquivo da pasta mapeada.
- O service worker exige subir `CACHE_VERSION` a cada publicação.

## Abordagens consideradas

**A. Manter biblioteca única e repertórios internos, só otimizar o cache.**
Descartada: não entrega "repertório = pasta" e preserva o custo de índice/backup.

**B. Pasta como repertório, índice único em arquivo na pasta, cache imediato das
vizinhas.** Escolhida. Entrega a estrutura que o usuário já tem no cartão, mantém a
busca completa e ataca a lentidão onde ela acontece.

**C. Pasta como repertório sem índice global (busca só na pasta atual).**
Descartada: o usuário pediu explicitamente busca completa.

**D. Prévia em baixa resolução e refinamento depois.**
Descartada como solução principal: dá salto visual e não resolve PDF ainda não
analisado. Pode ser acrescentada depois se a primeira abertura ainda incomodar.

## Decisões tomadas na conversa

- Editor de anotações do app **removido**; Samsung Notes é o único lugar de escrita.
- Repertório = **pasta real no cartão SD**; cada pasta/subpasta é um repertório.
- Navegação por pastas **com busca completa** (não apenas busca leve).
- O índice atualiza em segundo plano a cada entrada; a busca segue usando o índice
  anterior até a atualização terminar.
- Lentidão atacada com **cache imediato das cifras vizinhas** (atual ± 1),
  inclusive quando a cifra veio de uma pasta, sem o atraso de 1,2 s atual.

## Design

### Estrutura na pasta

```
Cifras/
├─ Domingo/
│  ├─ 01 - Música A.pdf
│  ├─ 02 - Música B.docx
│  └─ Ensaio/
│     └─ 01 - Música C.png
└─ .cifras-indice.json
```

- Entrar numa pasta abre o repertório daquela pasta: seus **arquivos diretos**, em
  ordem natural de nome (`01`, `02`, `10`). Subpastas são navegáveis como
  sub-repertórios e não entram na lista da pasta pai.
- A ordem é a do nome do arquivo. Não há arrastar para reordenar: renomear o arquivo
  reorganiza o repertório. **Decisão do autor do design**, para evitar escrever
  metadados de ordem no cartão.
- O app não cria, move nem apaga pastas/cifras. As únicas escritas são o arquivo de
  índice e o zip/PDF gerado quando o usuário exporta.

### Índice (` .cifras-indice.json`)

Um arquivo oculto na raiz da pasta, com entradas por caminho relativo:

```
{
  "versao": 1,
  "geradoEm": 1734500000000,
  "entradas": {
    "Domingo/01 - Música A.pdf": {
      "nome": "Música A", "artista": "", "tom": "G",
      "etiquetas": [], "favorita": false,
      "texto": "...", "tamanho": 12345, "modificado": 1734400000000
    }
  }
}
```

- Na abertura do app, o arquivo é lido uma vez e a busca já funciona com ele.
- A cada entrada (abertura do app ou reconexão da pasta) dispara-se uma reindexação
  **em segundo plano**. **Decisão do autor do design:** "entrar" significa entrar no
  app/reconectar a pasta; entrar numa pasta apenas lista os arquivos diretos dela,
  sem esperar o índice.
- A reindexação compara caminho, tamanho e data de modificação. Só extrai texto de
  arquivos novos ou alterados. Escreve num arquivo temporário e substitui o anterior
  no fim, para não corromper o índice se o app for fechado no meio.
- Enquanto reindexa, a busca usa o índice carregado; quando termina, o novo índice
  substitui o anterior silenciosamente, com aviso discreto.
- Edições de metadados (nome, artista, tom, etiquetas, favorita) são gravadas no
  índice. A reindexação **mescla** por caminho e preserva campos editados quando o
  arquivo não mudou.
- Busca sem acentos, como hoje.

### Anotações

- Remover: botão **Anotar**, barra inteira de anotação (cores, espessura, desfazer,
  borracha, limpar, rolar, cancelar, salvar), **Remover anotações**, cópias limpas em
  `.cifras-originais`, store `originals` e o campo `annotationsFlattened`.
- O visualizador passa a ser **somente leitura**: zoom, anterior/próxima, invertar,
  ir para página, tela cheia, localizar arquivo, baixar cópia.
- O item "Abrir em outro app" passa a se chamar **Anotar no Samsung Notes**. Para
  cifras da pasta, o modal **Localizar arquivo** mostra o nome da pasta raiz e o
  caminho relativo (ex.: `Cifras/Domingo/01 - Música A.pdf`) e as instruções
  Meus Arquivos → pasta → arquivo → Abrir com → Samsung Notes, com botão de copiar
  esse caminho. O navegador não conhece o caminho absoluto do cartão SD. Manter o
  compartilhamento (`navigator.share`) como alternativa.
- **Decisão do autor do design:** não acrescentar botão "Aplicar anotação". O usuário
  salva a anotação no mesmo arquivo da pasta; a reindexação detecta a mudança e a
  exportação passa a incluir a anotação. O modal avisa isso explicitamente.

### Visualizador (velocidade)

- A fila de músicas é a ordem dos arquivos da pasta atual.
- Ao abrir uma cifra, carregar blob e documento pdf.js da atual e **imediatamente**
  (sem os 1,2 s atuais) iniciar o carregamento da anterior e da seguinte, também
  quando a fila veio de uma pasta.
- Manter no máximo **três documentos PDF decodificados** (atual ± 1) e seus blobs em
  memória; descartar os mais distantes.
- `showSong()` reaproveita blob/doc em cache quando a música já foi carregada, em vez
  de zerar `currentBlob` e reler do cartão.
- Com o doc vizinho pronto, trocar de música só renderiza a página. Manter o
  `IntersectionObserver` e a renderização sob demanda, limitando o tamanho do canvas.
- Sem prévia em baixa resolução nesta etapa (opção D ficou de fora).

### Exportar

- O botão **Exportar** vive na visão da pasta e age sobre os arquivos diretos dela.
- Gera `.zip` com os arquivos reais, na ordem dos nomes, e mantém a opção de **PDF
  único** (PDFs e imagens; DOC/DOCX ficam de fora com aviso).
- Sem repertórios internos, o modal antigo de exportação de lista desaparece.

### Navegação, sessão e dados

- A tela principal vira a árvore de pastas; a busca é global. A aba de repertórios
  internos sai. **Decisão do autor do design.**
- Botão voltar: fecha visualizador/modal ou sobe uma pasta.
- A sessão (pasta atual, busca, ordenação, zoom, cifra e posição de leitura) continua
  em `localStorage` por até 12 h.
- IndexedDB mantém só o que é necessário para sessão, cache em memória e arquivos
  importados sem pasta (Safari). Stores `lists`, `originals` e campos de anotação
  saem.
- `.cifras-indice.json` substitui `cifras-backup.json` como único arquivo de dados.
  Ao encontrar um backup antigo, o app **não o apaga**: avisa uma vez e oferece
  baixá-lo como JSON para referência. Repertórios antigos não são convertidos
  automaticamente em pastas, porque isso exigiria mover arquivos do usuário.

## Resoluções das perguntas do revisor

1. **Fila ao abrir um resultado da busca:** a fila de anterior/próxima segue os
   **resultados da busca** (como já acontece hoje na biblioteca), não os arquivos da
   pasta onde o arquivo está. Assim ◀▶ percorre exatamente o que você procurou. O
   pré-carregamento segue a mesma fila. **Decisão do autor do design**, coerente com
   o comportamento atual.
2. **Metadados na interface:** nome, artista, tom, etiquetas e favorita continuam
   editáveis numa janela de detalhes da cifra. O `nome` é rótulo de exibição e pode
   divergir do nome do arquivo; a ordem do repertório continua sendo a do nome do
   arquivo. Filtros por etiqueta e favorita continuam na busca. **Decisão do autor
   do design**, para não perder o que existe hoje.
3. **Modo sem File System Access API (Safari):** o usuário vê uma lista plana dos
   arquivos importados ("Biblioteca local"), que funciona como um único repertório
   local. A busca cobre também esses importados, usando os textos já guardados no
   IndexedDB. A importação continua disponível como hoje. **Decisão do autor do
   design.**
4. **Caminho para o Samsung Notes:** a File System Access API não expõe o caminho
   absoluto do cartão SD. O modal mostra e copia o **nome da pasta raiz + caminho
   relativo** (ex.: `Cifras/Domingo/01 - Música A.pdf`), que é o que o navegador
   realmente conhece. A promessa de "caminho exato" foi removida do spec. Já era
   assim no app atual; está registrado no README.
5. **Dados já existentes:** na primeira execução da versão nova, os metadados e
   textos atuais do IndexedDB são reaproveitados por `folderPath` ao montar o
   `.cifras-indice.json`. Arquivos importados sem pasta permanecem no IndexedDB no
   modoBiblioteca local. **Decisão do autor do design**, para não perder trabalho
   feito nas versões anteriores.

## O que fica para quem implementar

- Detalhes de ordem natural dos nomes, escrita atômica do índice e limites de
  memória dos canvas.
- Quais ícones/botões do toolbar permanecem após a remoção da barra de anotação.
- Textos exatos dos avisos e do modal do Samsung Notes.
