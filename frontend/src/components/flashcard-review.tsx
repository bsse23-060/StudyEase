"use client";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Skeleton } from "@/components/ui";
import { api, json } from "@/lib/api/client";
import { detail, endpoints } from "@/lib/api/endpoints";
import type { Deck, Flashcard } from "@/lib/api/types";

type ReviewProps = { deck: Deck; session: string; done: () => void };
type Attempt = { quality: number; idempotency_key: string };
type Result = { card: Flashcard; quality: number };

export function FlashcardReview({ deck, session, done }: ReviewProps) {
  const due = useQuery({
    queryKey: ["due-session", deck.id, session],
    queryFn: () => api<Flashcard[]>(`${detail(endpoints.decks, deck.id)}due/`),
    staleTime: Infinity,
    gcTime: 0,
  });
  if (due.isLoading) return <Skeleton />;
  if (!due.data)
    return (
      <Empty
        title="Could not load due cards"
        body="Your cards haven’t changed."
        action={
          <>
            <Button onClick={() => due.refetch()}>Try again</Button>{" "}
            <Button variant="secondary" onClick={done}>
              Back to decks
            </Button>
          </>
        }
      />
    );
  if (!due.data.length)
    return (
      <Empty
        title="No cards due"
        body="Your deck is up to date."
        action={<Button onClick={done}>Back to decks</Button>}
      />
    );
  return <Session cards={due.data} deck={deck} done={done} />;
}

function Session({
  cards,
  deck,
  done,
}: {
  cards: Flashcard[];
  deck: Deck;
  done: () => void;
}) {
  const [queue] = useState(() => cards);
  const [results, setResults] = useState<Result[]>([]);
  const [finished, setFinished] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const card = queue[results.length];
  if (!card || finished) {
    const missed = results.filter((result) => result.quality < 3);
    return (
      <section
        className="card mx-auto max-w-2xl p-6"
        aria-label="Review summary"
      >
        <p className="text-sm font-bold text-emerald-800">{deck.name}</p>
        <h2 className="mt-1 text-2xl font-black" tabIndex={-1} autoFocus>
          Session recap
        </h2>
        <p className="mt-3">
          Reviewed {results.length} of {queue.length} · Remembered{" "}
          {results.length - missed.length} · Revisit {missed.length}
        </p>
        {unconfirmed ? (
          <p role="status">
            The last rating is unconfirmed and not included here. Reopen the
            deck to check what is due.
          </p>
        ) : (
          card && <p className="mt-2 text-sm">Unrated cards are still due.</p>
        )}
        {missed.length > 0 && (
          <>
            <h3 className="mt-5 font-bold">Practice these again</h3>
            <ul className="mt-2 space-y-2">
              {missed.map(({ card: item }) => (
                <li key={item.id}>
                  <details className="rounded-xl bg-slate-50 p-3">
                    <summary className="cursor-pointer font-semibold">
                      {item.question}
                    </summary>
                    <p className="prose-safe mt-2">{item.answer}</p>
                  </details>
                </li>
              ))}
            </ul>
          </>
        )}
        <Button className="mt-5" onClick={done}>
          Back to decks
        </Button>
      </section>
    );
  }
  return (
    <RateCard
      key={card.id}
      deckId={deck.id}
      card={card}
      position={results.length + 1}
      total={queue.length}
      finish={(uncertain) => {
        setUnconfirmed(uncertain);
        setFinished(true);
      }}
      saved={(quality) => setResults((old) => [...old, { card, quality }])}
    />
  );
}

function RateCard({
  deckId,
  card,
  position,
  total,
  finish,
  saved,
}: {
  deckId: number;
  card: Flashcard;
  position: number;
  total: number;
  finish: (uncertain: boolean) => void;
  saved: (quality: number) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [retryRating, setRetryRating] = useState<number | null>(null);
  const intent = useRef<Attempt | null>(null);
  const lock = useRef(false);
  async function rate(quality: number) {
    if (
      !revealed ||
      lock.current ||
      (intent.current && intent.current.quality !== quality)
    )
      return;
    lock.current = true;
    intent.current ??= { quality, idempotency_key: crypto.randomUUID() };
    setPending(true);
    setError("");
    try {
      await api(`${detail(endpoints.decks, deckId)}cards/${card.id}/review/`, {
        method: "POST",
        ...json(intent.current),
      });
      saved(quality);
    } catch {
      // If the reply was lost AFTER the save, the same intent must be replayed;
      // sending a new key (or changing quality) could count a card twice.
      setRetryRating(quality);
      setError(
        "Could not confirm your rating. Retry the same rating to check it.",
      );
      lock.current = false;
      setPending(false);
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.repeat ||
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        (e.target instanceof HTMLElement &&
          e.target.closest('input, textarea, select, [contenteditable="true"]'))
      )
        return;
      if (
        e.code === "Space" &&
        !revealed &&
        !(
          e.target instanceof HTMLElement &&
          e.target.closest("button, a, summary")
        )
      ) {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && !intent.current && /^[0-5]$/.test(e.key)) {
        e.preventDefault();
        void rate(Number(e.key));
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <section
      className="card mx-auto max-w-2xl p-7 text-center"
      aria-label="Card review"
    >
      <p className="text-sm font-bold text-emerald-800">
        Card {position} of {total}
      </p>
      <h2 className="mt-8 text-2xl font-black" tabIndex={-1} autoFocus>
        {card.question}
      </h2>
      {revealed ? (
        <>
          <div className="prose-safe mt-8 rounded-xl bg-slate-50 p-5">
            {card.answer}
          </div>
          <p id="rating-help" className="mt-6 text-sm text-slate-600">
            Keyboard 0–5 · 0–2 forgot · 3 difficult · 4 good · 5 effortless
          </p>
          <div
            role="group"
            aria-describedby="rating-help"
            aria-label="Review quality"
            className="mt-3 flex flex-wrap justify-center gap-2"
          >
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <Button
                key={n}
                disabled={pending || !!error}
                variant={n < 3 ? "secondary" : "primary"}
                onClick={() => void rate(n)}
              >
                {n}
              </Button>
            ))}
          </div>
          {pending && <p role="status">Saving rating…</p>}
          {error && retryRating !== null && (
            <div className="mt-3">
              <p role="alert">{error}</p>
              <Button onClick={() => void rate(retryRating)}>
                Retry rating {retryRating}
              </Button>
            </div>
          )}
        </>
      ) : (
        <Button className="mt-8" onClick={() => setRevealed(true)}>
          Reveal answer <span className="sr-only">(Space)</span>
        </Button>
      )}
      <div className="mt-6">
        <Button
          variant="secondary"
          disabled={pending}
          onClick={() => finish(!!error)}
        >
          {error ? "Exit without confirming rating" : "Finish session"}
        </Button>
      </div>
    </section>
  );
}
