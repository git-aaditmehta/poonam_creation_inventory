/**
 * The app's only number box (2026-12-04): a TEXT box that accepts digits and one dot.
 * Scrolling the mouse wheel / trackpad over it or pressing ↑/↓ never changes the value, unlike a browser
 * "number" box (that changed a client's 100 into 99). Phones still show the number keypad.
 *
 * A decimal in a whole-number box (or too many decimals) is never removed or changed: the box turns red and a
 * form can't be submitted until it is corrected (the browser shows the message).
 *
 * Use onValueChange for screens that keep a number (number | ''), or onTextChange for screens that keep text.
 */
import React, { useEffect, useRef, useState } from 'react';
import { acceptNumberText, numberFromText, numberTextProblem } from '../utils/numberText';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'inputMode' | 'step' | 'min'> & {
  value: number | string | null | undefined;
  /** 0 = whole numbers only; 2 = rupees; 3 = kg. */
  decimals: number;
  onValueChange?: (v: number | '') => void;
  onTextChange?: (t: string) => void;
};

export const NumberInput: React.FC<Props> = ({ value, decimals, onValueChange, onTextChange, className, title, ...rest }) => {
  const outside = value === null || value === undefined ? '' : String(value);
  const [text, setText] = useState(outside);
  const ref = useRef<HTMLInputElement>(null);
  const problem = numberTextProblem(text, decimals);

  // The screen changed the value itself (form cleared, item opened): show it, unless it is what is typed already
  useEffect(() => {
    if (typeof value === 'number') {
      if (numberFromText(text) !== value) setText(String(value));
    } else if (outside !== text && !(outside === '' && text === '.')) {
      setText(outside);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outside]);

  // A form with this box can't be submitted while it shows a problem
  useEffect(() => {
    ref.current?.setCustomValidity(problem ?? '');
  }, [problem]);

  return (
    <input
      {...rest}
      ref={ref}
      type="text"
      inputMode={decimals > 0 ? 'decimal' : 'numeric'}
      autoComplete="off"
      spellCheck={false}
      className={`${className ?? ''}${problem ? ' error' : ''}`}
      title={problem ?? title}
      aria-invalid={problem ? true : undefined}
      value={text}
      onChange={(e) => {
        const t = acceptNumberText(e.target.value);
        if (t === null) return; // refused: the box keeps what it had
        setText(t);
        onTextChange?.(t);
        onValueChange?.(numberFromText(t));
      }}
    />
  );
};
