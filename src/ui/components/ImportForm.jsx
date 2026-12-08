import { useRef, useState } from 'react';
import { Button, buttonVariants } from '@cloudflare/kumo/components/button';
import { InputArea } from '@cloudflare/kumo/components/input';
import { FileText, UploadSimple } from '@phosphor-icons/react';
import { failure, info } from '../../lib/format.js';
import { importFormat, readImport } from '../../lib/import-form.js';
import { updateTree } from '../../lib/store.js';
import { StatusText } from './Controls.jsx';

// Imports pasted text or a file into the collections. `onImported` gets the counts of each import.
export function ImportForm({ idPrefix = '', onImported = () => {} }) {
  const textRef = useRef(null);
  const [message, setMessage] = useState(info(''));

  const importFrom = async (text, format) => {
    const imported = readImport(text, format);
    if (imported.error) {
      setMessage(failure(imported.error));
      return false;
    }
    await updateTree(() => ({ changed: imported.collections, changedFolders: imported.folders }));
    setMessage(info(imported.summary));
    onImported(imported.counts);
    return true;
  };

  const importText = async () => {
    if (await importFrom(textRef.current.value)) textRef.current.value = '';
  };

  const importFile = async (event) => {
    const [file] = event.target.files;
    if (file) await importFrom(await file.text(), importFormat(file));
    event.target.value = '';
  };

  return (
    <div className="flex flex-col gap-3">
      <InputArea
        ref={textRef}
        id={`${idPrefix}import-text`}
        rows={6}
        aria-label="Text or JSON to import"
        className="w-full font-mono text-xs"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          id={`${idPrefix}import`}
          variant="secondary"
          type="button"
          className="text-sm"
          onClick={importText}
          icon={<UploadSimple size={16} aria-hidden="true" />}
        >
          Import
        </Button>
        <label
          className={`${buttonVariants({ variant: 'secondary' })} relative cursor-pointer focus-within:ring-2 focus-within:ring-kumo-focus`}
        >
          <FileText size={16} aria-hidden="true" />
          <span>Import file</span>
          <input
            id={`${idPrefix}import-file`}
            type="file"
            accept=".json,.txt,application/json,text/plain"
            onChange={importFile}
            className="sr-only"
          />
        </label>
      </div>
      <StatusText id={`${idPrefix}import-result`} message={message} />
    </div>
  );
}
