# Open your first game on Linux

Play through a four-move checkmate, then see how Black could have stopped it.
You can follow the moves offline without an account or a chess engine.

## Get Zobrist and the games

1. Download the [Zobrist 0.3.0 AppImage for Linux x86-64](https://github.com/echo8134/zobrist/releases/download/v0.3.0/zobrist_0.3.0_amd64.AppImage).
2. Save [the two example games](https://raw.githubusercontent.com/echo8134/zobrist/v0.3.0/crates/cli/tests/fixtures/clean.pgn) as `clean.pgn`. If your browser shows the moves as text, press **Ctrl+S** and keep the `.pgn` extension.
3. Open a terminal in the folder that contains the AppImage. Make it executable and start Zobrist.

   ```sh
   chmod u+x zobrist_0.3.0_amd64.AppImage
   ./zobrist_0.3.0_amd64.AppImage
   ```

   If the AppImage cannot mount because FUSE is unavailable, run `APPIMAGE_EXTRACT_AND_RUN=1 ./zobrist_0.3.0_amd64.AppImage`.

## Find the move that saves Black

1. Choose **Files → Open → PGN file…** and select `clean.pgn`. The list shows Alpha vs Beta and Gamma vs Delta.
2. Open **1** to see Alpha vs Beta. In a narrow window, choose **Collapse the icon bar** at the top left to give the board more room.
3. Select **Qxf7#** in the move list. The white queen on f7 delivers checkmate. The black king on e8 is highlighted in red.
4. Select **g6** in parentheses. This alternative to **Nf6??** blocks the queen's path to f7. Press **→** to see the white queen retreat to f3, then **←** to go back.
5. Select **Qxf7#** again to return to the game as played. Following either line leaves the PGN file unchanged.
