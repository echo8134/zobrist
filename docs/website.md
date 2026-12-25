# Use Zobrist in the browser

At [zobrist.app](https://zobrist.app) you can analyse games without installing anything. What you save is in your account, so you find it again on every computer.

The website looks and works like the app, but it does less. It has no databases of your own, no import from Lichess or Chess.com, and no opening training. For these, [install the app](install.md).

## 1. Sign in

1. Open [zobrist.app](https://zobrist.app).
2. Click **Sign in with Google** or **Continue with email**.

The website is in a closed beta. You can sign in, but a new account has to be approved before it works. Until then you see *Your account is waiting for approval.* **Check again** tells you whether it is ready.

On your first visit, Zobrist offers you a short tour.

## 2. Analyse a game

1. On the page **Files**, click **Open** and choose **Paste PGN…**
2. Paste the game and click **Open as new game**. To start with an empty board instead, click the plus at the top.
3. Go to a move and play a different one. It becomes a variation.
4. To write a comment, open the menu **View** and choose **Comments**.
5. Click the chip icon above the board. Stockfish starts in your browser, and there is nothing to install.

![A game on the website. The board is on the left, with the lines of Stockfish below it. On the right are the moves with a variation and its comment.](/images/website.png)

Stockfish can also go through the whole game and mark the mistakes. That works [as in the app](engines.md#_3-analyse-a-whole-game), and so do the [arrow keys](first-game.md#_2-play-through-it) and the [arrows and circles](settings.md#draw-on-the-board).

## 3. Save it

Press <kbd>Ctrl</kbd>+<kbd>S</kbd>. The first time, Zobrist asks for the players and the event. Then click **Save**.

You find the game again on the page **Files**, in the folder **My analyses**. Click it there, and double-click it in the list to open it.

Every time you save, Zobrist keeps the state before. To go back to one:

1. Click the game in **My analyses**.
2. Click **Earlier states** and choose one.
3. Click **Restore**. The state that you had until now stays in the list too.

To continue in the app, choose **Copy PGN** in the menu **Edit**. In the app, open the page **Files**, click **Open**, and choose **Paste PGN…**

## 4. Look up a position

**Cloud** above the board searches collections of games on the website. Which of them you can use depends on your account.

1. Go to the position and click **Cloud**. If Zobrist asks for a collection, choose one.
2. You see which moves were played, how often, and the games.
3. Double-click a game to open it in a new tab.

Zobrist sends the position on your board to the server while **Cloud** is open.

## What the website stores

The games that you save are on the server of Zobrist, not on your computer. Games that are open but not saved stay in this browser until you sign out. Under **User** you see how much of your storage is in use.

You cannot delete a saved game yourself.

The website may ask *Help improve Zobrist?* The question says who sees what you do on the website if you click **Share**, and for how long. Your games are never part of it. You can change your answer in **Settings**, under **Privacy**. If you turn it off there, Zobrist deletes what it recorded.
