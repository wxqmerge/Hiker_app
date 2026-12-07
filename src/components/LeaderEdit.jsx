import { useState, useEffect, useRef } from 'react';

/**
 * Small inline form for editing a hike leader name, replacing the native
 * `prompt()` dialog. Submits on Enter, cancels on Escape.
 * Shows a datalist of existing leaders for quick selection.
 */
export default function LeaderEdit({ initialLeader, leaders = [], onSave, onCancel, tt = (s) => s }) {
  const [value, setValue] = useState(initialLeader || '');
  const inputRef = useRef(null);
  const listId = useRef(`leader-list-${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    onSave(trimmed);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex items-center gap-1 mt-1"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      title={tt('Edit hike leader')}
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
        placeholder="Leader name"
        aria-label="Leader name"
        list={listId.current}
        // select-text: the cell around a draggable slot is user-select:none so
        // drags win over selection - this input must opt back in (it selects
        // its own text on mount for quick leader replacement).
        className="select-text flex-1 min-w-0 text-xs border border-blue-300 rounded px-1.5 py-0.5 focus:ring-blue-500 focus:border-blue-500"
      />
      <datalist id={listId.current}>
        {leaders.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <button type="submit" className="text-xs font-medium text-green-700 hover:text-green-900" title={tt('Save leader')}>
        Save
      </button>
      <button type="button" onClick={onCancel} className="text-xs text-gray-500 hover:text-gray-700" title={tt('Cancel')}>
        Cancel
      </button>
    </form>
  );
}
