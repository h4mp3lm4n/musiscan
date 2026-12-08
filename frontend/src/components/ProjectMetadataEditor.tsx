import React, { useEffect, useMemo, useState } from 'react';
import { Tag, User, Music, Plus, X, Check } from 'lucide-react';
import type { LibraryTaxonomy, ProjectInfo } from '../types';

interface ProjectMetadataEditorProps {
  project: ProjectInfo;
  taxonomy: LibraryTaxonomy;
  onSave: (patch: { name?: string; artist?: string; genre?: string; tags?: string[] }) => Promise<void>;
}

export const ProjectMetadataEditor: React.FC<ProjectMetadataEditorProps> = ({
  project,
  taxonomy,
  onSave,
}) => {
  const [name, setName] = useState(project.name);
  const [artist, setArtist] = useState(project.artist);
  const [genre, setGenre] = useState(project.genre);
  const [tags, setTags] = useState<string[]>(project.tags);
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(project.name);
    setArtist(project.artist);
    setGenre(project.genre);
    setTags(project.tags);
    setTagInput('');
  }, [project.id, project.name, project.artist, project.genre, project.tags]);

  const dirty =
    name.trim() !== project.name ||
    artist.trim() !== project.artist ||
    genre.trim() !== project.genre ||
    JSON.stringify(tags) !== JSON.stringify(project.tags);

  const normalizedSelected = useMemo(() => new Set(tags.map((t) => t.toLowerCase())), [tags]);

  // Existing tags from library not yet selected, filtered by current input
  const suggestedTags = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    return taxonomy.tags.filter((t) => {
      if (normalizedSelected.has(t.toLowerCase())) return false;
      if (!q) return true;
      return t.toLowerCase().includes(q);
    });
  }, [taxonomy.tags, normalizedSelected, tagInput]);

  // Check if user typed something very close to an existing tag (prevents duplicates!)
  const similarExistingTag = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    if (q.length < 2) return null;
    return (
      taxonomy.tags.find(
        (t) =>
          t.toLowerCase() === q ||
          (t.toLowerCase().startsWith(q) && t.toLowerCase() !== q) ||
          (q.startsWith(t.toLowerCase()) && t.length >= 3)
      ) ?? null
    );
  }, [tagInput, taxonomy.tags]);

  const addTag = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    // Prefer canonical casing from taxonomy if an exact case-insensitive match exists
    const canonical =
      taxonomy.tags.find((t) => t.toLowerCase() === clean.toLowerCase()) ?? clean;
    if (!normalizedSelected.has(canonical.toLowerCase())) {
      setTags((prev) => [...prev, canonical]);
    }
    setTagInput('');
  };

  const removeTag = (tagToRemove: string) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        name: name.trim() || project.name,
        artist: artist.trim(),
        genre: genre.trim(),
        tags,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="meta-editor" onSubmit={handleSave}>
      <div className="meta-fields">
        <label className="meta-field">
          <span className="tiny muted">Titel</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Titel des Stücks"
          />
        </label>

        <label className="meta-field">
          <span className="tiny muted row gap-1">
            <User size={12} /> Interpret / Komponist
          </span>
          <input
            type="text"
            list="musiscan-artists"
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            placeholder="z. B. J. S. Bach, Ludovico Einaudi…"
          />
          <datalist id="musiscan-artists">
            {taxonomy.artists.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </label>

        <label className="meta-field">
          <span className="tiny muted row gap-1">
            <Music size={12} /> Art des Liedes
          </span>
          <input
            type="text"
            list="musiscan-genres"
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
            placeholder="z. B. Klassik, Pop, Jazz, Etüde…"
          />
          <datalist id="musiscan-genres">
            {taxonomy.genres.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
      </div>

      <div className="meta-tags-row">
        <div className="row gap-1 wrap">
          <span className="tiny muted row gap-1">
            <Tag size={12} /> Tags:
          </span>
          {tags.map((t) => (
            <span key={t} className="tag-chip active">
              {t}
              <button
                type="button"
                className="tag-remove"
                onClick={() => removeTag(t)}
                title="Tag entfernen"
              >
                <X size={11} />
              </button>
            </span>
          ))}

          <div className="tag-input-wrap">
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag(tagInput);
                }
              }}
              placeholder="Tag hinzufügen…"
            />
            <button
              type="button"
              className="btn-icon"
              onClick={() => addTag(tagInput)}
              disabled={!tagInput.trim()}
              title="Tag hinzufügen"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {similarExistingTag &&
          similarExistingTag.toLowerCase() !== tagInput.trim().toLowerCase() && (
            <div className="tiny text-amber">
              Ähnlicher Tag vorhanden:{' '}
              <button
                type="button"
                className="btn-link"
                onClick={() => addTag(similarExistingTag)}
              >
                „{similarExistingTag}“ übernehmen
              </button>
            </div>
          )}

        {suggestedTags.length > 0 && (
          <div className="row gap-1 wrap">
            <span className="tiny muted">Vorhandene Tags:</span>
            {suggestedTags.slice(0, 12).map((t) => (
              <button
                key={t}
                type="button"
                className="tag-chip suggestion"
                onClick={() => addTag(t)}
              >
                + {t}
              </button>
            ))}
          </div>
        )}
      </div>

      {dirty && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
            <Check size={14} /> Metadaten speichern
          </button>
        </div>
      )}
    </form>
  );
};
