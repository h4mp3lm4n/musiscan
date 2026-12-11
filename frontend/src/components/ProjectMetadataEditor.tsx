import React, { useEffect, useMemo, useState } from 'react';
import { Tag, User, Music, Plus, X, Check, Star, KeyRound, StickyNote, Users } from 'lucide-react';
import type { LibraryTaxonomy, ProjectInfo } from '../types';

const COMMON_KEYS = [
  'C-Dur', 'G-Dur', 'D-Dur', 'A-Dur', 'E-Dur', 'H-Dur', 'F-Dur', 'B-Dur', 'Es-Dur', 'As-Dur',
  'a-Moll', 'e-Moll', 'h-Moll', 'fis-Moll', 'cis-Moll', 'd-Moll', 'g-Moll', 'c-Moll', 'f-Moll',
];

interface ProjectMetadataEditorProps {
  project: ProjectInfo;
  taxonomy: LibraryTaxonomy;
  onSave: (patch: {
    name?: string;
    artist?: string;
    genre?: string;
    tags?: string[];
    musical_key?: string;
    difficulty?: number;
    notes?: string;
    voice_label?: string;
  }) => Promise<void>;
}

export const ProjectMetadataEditor: React.FC<ProjectMetadataEditorProps> = ({
  project,
  taxonomy,
  onSave,
}) => {
  const [name, setName] = useState(project.name);
  const [artist, setArtist] = useState(project.artist);
  const [genre, setGenre] = useState(project.genre);
  const [musicalKey, setMusicalKey] = useState(project.musical_key ?? '');
  const [voiceLabel, setVoiceLabel] = useState(project.voice_label ?? '');
  const [difficulty, setDifficulty] = useState(project.difficulty ?? 0);
  const [notes, setNotes] = useState(project.notes ?? '');
  const [tags, setTags] = useState<string[]>(project.tags);
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(project.name);
    setArtist(project.artist);
    setGenre(project.genre);
    setMusicalKey(project.musical_key ?? '');
    setVoiceLabel(project.voice_label ?? '');
    setDifficulty(project.difficulty ?? 0);
    setNotes(project.notes ?? '');
    setTags(project.tags);
    setTagInput('');
  }, [
    project.id,
    project.name,
    project.artist,
    project.genre,
    project.musical_key,
    project.voice_label,
    project.difficulty,
    project.notes,
    project.tags,
  ]);

  const dirty =
    name.trim() !== project.name ||
    artist.trim() !== project.artist ||
    genre.trim() !== project.genre ||
    musicalKey.trim() !== (project.musical_key ?? '') ||
    voiceLabel.trim() !== (project.voice_label ?? '') ||
    difficulty !== (project.difficulty ?? 0) ||
    notes.trim() !== (project.notes ?? '') ||
    JSON.stringify(tags) !== JSON.stringify(project.tags);

  const normalizedSelected = useMemo(() => new Set(tags.map((t) => t.toLowerCase())), [tags]);

  const suggestedTags = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    return taxonomy.tags.filter((t) => {
      if (normalizedSelected.has(t.toLowerCase())) return false;
      if (!q) return true;
      return t.toLowerCase().includes(q);
    });
  }, [taxonomy.tags, normalizedSelected, tagInput]);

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
        musical_key: musicalKey.trim(),
        voice_label: voiceLabel.trim(),
        difficulty,
        notes: notes.trim(),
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
            <User size={12} /> Komponist / Interpret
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
            <Music size={12} /> Genre / Art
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

        <label className="meta-field">
          <span className="tiny muted row gap-1">
            <KeyRound size={12} /> Tonart
          </span>
          <input
            type="text"
            list="musiscan-keys"
            value={musicalKey}
            onChange={(e) => setMusicalKey(e.target.value)}
            placeholder="z. B. e-Moll, C-Dur…"
          />
          <datalist id="musiscan-keys">
            {COMMON_KEYS.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
        </label>

        <label className="meta-field">
          <span className="tiny muted row gap-1">
            <Users size={12} /> Stimme / Besetzung
          </span>
          <input
            type="text"
            value={voiceLabel}
            onChange={(e) => setVoiceLabel(e.target.value)}
            placeholder="z. B. Dirigierpartitur, 1. Klarinette Bb, Sopran"
          />
        </label>

        <div className="meta-field">
          <span className="tiny muted">Schwierigkeit</span>
          <div className="star-rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`star-btn ${n <= difficulty ? 'filled' : ''}`}
                onClick={() => setDifficulty(n === difficulty ? 0 : n)}
                title={`Schwierigkeit ${n}/5`}
              >
                <Star size={16} fill={n <= difficulty ? 'currentColor' : 'none'} />
              </button>
            ))}
            {difficulty > 0 && <span className="tiny muted">{difficulty}/5</span>}
          </div>
        </div>
      </div>

      <label className="meta-field">
        <span className="tiny muted row gap-1">
          <StickyNote size={12} /> Übe-Notizen &amp; Hinweise
        </span>
        <textarea
          rows={2}
          className="meta-textarea"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="z. B. Takt 12–16 langsam üben, Pedal bei Akkordwechsel…"
        />
      </label>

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
