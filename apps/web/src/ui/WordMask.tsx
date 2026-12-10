import { MASK_BLANK } from '@kritzel/shared';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';
import { formatWordMask } from './wordMaskFormat.js';

interface WordMaskProps {
  /** The word as guessers see it: blanks for hidden letters, revealed letters shown. */
  mask: string;
  className?: string;
}

/**
 * The mask in mono with wide letter spacing and the letter count of each
 * written word (DESIGN §4 and §8, spec 013 AC-013-11). A revealed letter pops in.
 */
export function WordMask({ mask, className }: WordMaskProps) {
  const { parts, summary, isMultiWord } = formatWordMask(mask);
  return (
    <span
      className={cx(
        'inline-flex max-w-full flex-wrap items-center justify-center gap-2',
        className,
      )}
    >
      <span
        data-testid="word-mask"
        data-mask={mask}
        data-word-counts={summary}
        // Read as the letter counts, then the mask letter by letter with its hints.
        role="img"
        aria-label={`${t('game.letterCount', { counts: summary })}. ${Array.from(mask).join(' ')}`}
        // Smaller while the on-screen keyboard is open, so even the longest word leaves room for the canvas.
        className="inline-flex flex-wrap items-baseline justify-center gap-x-3 font-mono text-subheading font-semibold text-fg typing:text-label typing:font-semibold sm:text-heading"
      >
        {parts.map((part, wordIndex) => (
          <span key={wordIndex} className="inline-flex items-baseline whitespace-nowrap">
            {part.chars.map((char, charIndex) => (
              <span
                // A revealed letter is a new element, so its entrance animation runs.
                key={`${wordIndex}-${charIndex}-${char}`}
                className={cx(
                  'mx-[0.12em] inline-block',
                  char === MASK_BLANK ? 'text-fg-secondary' : 'animate-pop',
                )}
              >
                {char}
              </span>
            ))}
            {isMultiWord ? (
              <sup
                aria-hidden
                data-testid="word-part-length"
                className="ml-0.5 text-caption font-medium text-fg-muted"
              >
                {part.count}
              </sup>
            ) : null}
          </span>
        ))}
      </span>
      <span
        aria-hidden
        data-testid="letter-counts"
        className="rounded-full border border-line px-2 py-0.5 font-mono text-caption text-fg-secondary typing:hidden"
      >
        {summary}
      </span>
    </span>
  );
}
