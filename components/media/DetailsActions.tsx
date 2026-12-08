"use client";

import { useState } from "react";
import { FaPlay } from "react-icons/fa6";
import { FiExternalLink } from "react-icons/fi";
import Button from "@/components/ui/Button";
import WatchlistButton from "@/components/watchlist/WatchlistButton";
import type { WatchlistEntry } from "@/components/watchlist/WatchlistProvider";
import { safeHttpUrl, safeImdbId, safeYoutubeKey } from "@/lib/security/sanitization";
import TrailerModal, { type TrailerTarget } from "./TrailerModal";

interface DetailsActionsProps {
  title: string;
  trailerKey: string | null;
  entry: Omit<WatchlistEntry, "addedAt">;
  homepage: string | null;
  imdbId: string | null;
}

const EXTERNAL =
  "inline-flex h-13 cursor-pointer items-center gap-2 rounded-full border border-white/25 bg-white/10 px-6 text-sm font-semibold text-white backdrop-blur-md transition-[background-color,border-color,scale] duration-300 hover:border-white/50 hover:bg-white/[0.16] active:scale-[0.97]";

export default function DetailsActions({ title, trailerKey, entry, homepage, imdbId }: DetailsActionsProps) {
  const [trailer, setTrailer] = useState<TrailerTarget | null>(null);
  // TMDb data is external input. Re-validate here as defence in depth so a
  // compromised/upstream payload can never become a javascript: href.
  const safeTrailerKey = safeYoutubeKey(trailerKey);
  const safeHomepage = safeHttpUrl(homepage);
  const safeImdb = safeImdbId(imdbId);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        {safeTrailerKey && (
          <Button variant="primary" size="lg" onClick={() => setTrailer({ key: safeTrailerKey, title })}>
            <FaPlay className="size-3" aria-hidden />
            Watch trailer
          </Button>
        )}

        <WatchlistButton entry={entry} variant="label" />

        {safeHomepage && (
          <a href={safeHomepage} target="_blank" rel="noreferrer noopener" className={EXTERNAL}>
            Official site
            <FiExternalLink className="size-3.5" aria-hidden />
          </a>
        )}

        {safeImdb && (
          <a href={`https://www.imdb.com/title/${safeImdb}/`} target="_blank" rel="noreferrer noopener" className={EXTERNAL}>
            IMDb
            <FiExternalLink className="size-3.5" aria-hidden />
          </a>
        )}
      </div>

      <TrailerModal trailer={trailer} onClose={() => setTrailer(null)} />
    </>
  );
}
