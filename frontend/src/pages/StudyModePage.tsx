import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  GraduationCap,
  HelpCircle,
  Layers,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { useFoundation } from '../context/FoundationContext';
import { StudyItem, StudyItemType } from '../types/api';

export default function StudyModePage() {
  const {
    activeWorkspaceId,
    activeWorkspace,
    documents,
    studyItems,
    refreshStudyItems,
    settings,
    setActiveSection,
  } = useFoundation();

  const indexedDocs = useMemo(
    () => documents.filter((d) => d.status === 'indexed'),
    [documents]
  );

  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(5);
  const [generatingType, setGeneratingType] = useState<StudyItemType | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [activeItemId, setActiveItemId] = useState<string | null>(null);

  // Flashcard UI state
  const [cardIndex, setCardIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [onlyDifficult, setOnlyDifficult] = useState(false);

  useEffect(() => {
    setSelectedDocIds(indexedDocs.map((d) => d.id));
  }, [indexedDocs]);

  useEffect(() => {
    if (studyItems.length > 0 && !studyItems.some((s) => s.id === activeItemId)) {
      setActiveItemId(studyItems[0].id);
      setCardIndex(0);
      setFlipped(false);
    } else if (studyItems.length === 0) {
      setActiveItemId(null);
    }
  }, [studyItems, activeItemId]);

  const activeItem: StudyItem | null =
    studyItems.find((s) => s.id === activeItemId) || null;

  const toggleDocSelection = (docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  };

  const handleGenerate = async (itemType: StudyItemType) => {
    if (!activeWorkspaceId) return;
    setGeneratingType(itemType);
    setError(null);
    try {
      const res = await api.generateStudyItem(activeWorkspaceId, {
        item_type: itemType,
        document_ids: selectedDocIds.length > 0 ? selectedDocIds : undefined,
        count,
        topic: topic.trim(),
        model: settings.default_model,
      });
      await refreshStudyItems();
      setActiveItemId(res.item.id);
      setCardIndex(0);
      setFlipped(false);
      setOnlyDifficult(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Study generation failed.');
    } finally {
      setGeneratingType(null);
    }
  };

  const handleDeleteStudyItem = async (id: string) => {
    await api.deleteStudyItem(id);
    await refreshStudyItems();
  };

  // MCQ interactions
  const handleSelectMcqOption = async (qId: string, optionIdx: number) => {
    if (!activeItem || activeItem.progress.submitted) return;
    const nextSelected = {
      ...(activeItem.progress.selected_answers || {}),
      [qId]: optionIdx,
    };
    await api.updateStudyProgress(activeItem.id, {
      ...activeItem.progress,
      selected_answers: nextSelected,
    });
    await refreshStudyItems();
  };

  const handleSubmitMcq = async () => {
    if (!activeItem || !activeItem.payload.questions) return;
    const selected = activeItem.progress.selected_answers || {};
    let score = 0;
    for (const q of activeItem.payload.questions) {
      if (selected[q.id] === q.correct_index) score += 1;
    }
    await api.updateStudyProgress(activeItem.id, {
      selected_answers: selected,
      submitted: true,
      score,
    });
    await refreshStudyItems();
  };

  const handleResetMcq = async () => {
    if (!activeItem) return;
    await api.updateStudyProgress(activeItem.id, {
      selected_answers: {},
      submitted: false,
      score: 0,
    });
    await refreshStudyItems();
  };

  // Flashcard interactions
  const allCards = activeItem?.item_type === 'flashcard' ? activeItem.payload.cards || [] : [];
  const cardStatuses = activeItem?.progress?.statuses || {};
  const visibleCards = onlyDifficult
    ? allCards.filter((c) => cardStatuses[c.id] === 'difficult')
    : allCards;
  const safeIdx = visibleCards.length > 0 ? Math.min(cardIndex, visibleCards.length - 1) : 0;
  const currentCard = visibleCards[safeIdx] || null;

  const markCardStatus = async (status: 'known' | 'difficult') => {
    if (!activeItem || !currentCard) return;
    const nextStatuses = { ...cardStatuses, [currentCard.id]: status };
    await api.updateStudyProgress(activeItem.id, {
      ...activeItem.progress,
      statuses: nextStatuses,
    });
    await refreshStudyItems();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.35rem' }}>
      <section>
        <span className="eyebrow">
          <GraduationCap size={13} />
          <span>{activeWorkspace} • Document-Grounded Active Recall</span>
        </span>
        <h1 style={{ fontSize: 'var(--text-2xl)', marginBottom: '0.25rem' }}>
          Study Mode
        </h1>
        <p style={{ color: 'var(--color-ink-muted)', marginBottom: 0 }}>
          Generate interactive MCQ quizzes, flip flashcards with difficulty tracking, and
          topic-wise study summaries directly from your uploaded documents.
        </p>
      </section>

      {error && (
        <div className="alert-banner" role="alert">
          <span>{error}</span>
        </div>
      )}

      {indexedDocs.length === 0 ? (
        <div className="editorial-card">
          <h2 style={{ fontSize: 'var(--text-lg)' }}>No Indexed Documents Yet</h2>
          <p style={{ color: 'var(--color-ink-muted)' }}>
            Upload and index at least one PDF, DOCX, TXT, or MD document in &ldquo;{activeWorkspace}&rdquo;
            to generate grounded MCQs, flashcards, and study summaries.
          </p>
          <button
            type="button"
            className="btn btn-burgundy"
            onClick={() => setActiveSection('knowledge')}
          >
            <BookOpen size={15} />
            <span>Go to Knowledge Base</span>
          </button>
        </div>
      ) : (
        <>
          {/* Generator Controls */}
          <section className="editorial-card">
            <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.75rem' }}>
              Generate Study Material
            </h2>

            <div style={{ marginBottom: '0.85rem' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem' }}>
                Source Documents ({selectedDocIds.length} selected)
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                {indexedDocs.map((doc) => {
                  const checked = selectedDocIds.includes(doc.id);
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      className={`btn btn-sm ${checked ? 'btn-burgundy' : 'btn-outline'}`}
                      onClick={() => toggleDocSelection(doc.id)}
                    >
                      <FileText size={13} />
                      <span>{doc.filename}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-2" style={{ marginBottom: '0.9rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                  Optional Topic Focus
                </label>
                <input
                  type="text"
                  className="input-field"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder="e.g., Chapter 2, Neural Networks, or leave blank for all"
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                  Number of Questions / Cards ({count})
                </label>
                <input
                  type="range"
                  min={3}
                  max={12}
                  value={count}
                  onChange={(e) => setCount(Number(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
              <button
                type="button"
                className="btn btn-burgundy"
                onClick={() => handleGenerate('mcq')}
                disabled={generatingType !== null || selectedDocIds.length === 0}
              >
                <HelpCircle size={15} />
                <span>{generatingType === 'mcq' ? 'Generating MCQs…' : 'Generate MCQ Quiz'}</span>
              </button>
              <button
                type="button"
                className="btn btn-wine"
                onClick={() => handleGenerate('flashcard')}
                disabled={generatingType !== null || selectedDocIds.length === 0}
              >
                <Layers size={15} />
                <span>
                  {generatingType === 'flashcard' ? 'Generating Flashcards…' : 'Generate Flashcards'}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => handleGenerate('summary')}
                disabled={generatingType !== null || selectedDocIds.length === 0}
              >
                <BookOpen size={15} />
                <span>
                  {generatingType === 'summary' ? 'Generating Summary…' : 'Generate Study Summary'}
                </span>
              </button>
            </div>
          </section>

          {/* Saved Study Decks & Active Viewer */}
          {studyItems.length > 0 && (
            <div className="grid grid-3" style={{ alignItems: 'start' }}>
              {/* Saved List */}
              <section className="editorial-card" style={{ gridColumn: 'span 1' }}>
                <h2 style={{ fontSize: 'var(--text-base)', marginBottom: '0.65rem' }}>
                  Saved Study Sets ({studyItems.length})
                </h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                  {studyItems.map((item) => {
                    const isSelected = item.id === activeItem?.id;
                    return (
                      <div
                        key={item.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.4rem',
                          padding: '0.55rem 0.65rem',
                          borderRadius: 'var(--radius-sm)',
                          border: `1px solid ${isSelected ? 'var(--color-burgundy)' : 'var(--color-border)'}`,
                          backgroundColor: isSelected ? 'var(--color-cream-muted)' : 'var(--color-cream)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveItemId(item.id);
                            setCardIndex(0);
                            setFlipped(false);
                            setOnlyDifficult(false);
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            textAlign: 'left',
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: '0.84rem', color: 'var(--color-wine)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.title}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-ink-muted)', textTransform: 'uppercase' }}>
                            {item.item_type}
                          </div>
                        </button>
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => handleDeleteStudyItem(item.id)}
                          aria-label={`Delete ${item.title}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Active Viewer */}
              <section className="editorial-card" style={{ gridColumn: 'span 2' }}>
                {!activeItem ? null : activeItem.item_type === 'mcq' ? (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
                      <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>{activeItem.title}</h2>
                      {activeItem.progress.submitted ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span className="tag tag-burgundy">
                            Score: {activeItem.progress.score ?? 0} /{' '}
                            {activeItem.payload.questions?.length ?? 0} (
                            {Math.round(
                              ((activeItem.progress.score ?? 0) /
                                Math.max(1, activeItem.payload.questions?.length ?? 1)) *
                                100
                            )}
                            %)
                          </span>
                          <button type="button" className="btn btn-outline btn-sm" onClick={handleResetMcq}>
                            Retake
                          </button>
                        </div>
                      ) : (
                        <button type="button" className="btn btn-burgundy btn-sm" onClick={handleSubmitMcq}>
                          <CheckCircle2 size={14} />
                          <span>Submit Quiz</span>
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      {(activeItem.payload.questions || []).map((q, qIdx) => {
                        const chosen = activeItem.progress.selected_answers?.[q.id];
                        const submitted = Boolean(activeItem.progress.submitted);
                        return (
                          <div
                            key={q.id}
                            style={{
                              padding: '0.9rem',
                              borderRadius: 'var(--radius-sm)',
                              border: '1px solid var(--color-border)',
                              backgroundColor: 'var(--color-cream)',
                            }}
                          >
                            <div style={{ fontWeight: 700, color: 'var(--color-wine)', marginBottom: '0.55rem' }}>
                              {qIdx + 1}. {q.question}
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                              {q.options.map((opt, optIdx) => {
                                const isChosen = chosen === optIdx;
                                const isCorrect = q.correct_index === optIdx;
                                let bg = 'var(--color-cream-elevated)';
                                let border = 'var(--color-border)';
                                if (submitted) {
                                  if (isCorrect) {
                                    bg = 'var(--color-status-ok-bg)';
                                    border = 'var(--color-wine)';
                                  } else if (isChosen && !isCorrect) {
                                    bg = 'rgba(242, 145, 145, 0.35)';
                                    border = 'var(--color-burgundy)';
                                  }
                                } else if (isChosen) {
                                  bg = 'var(--color-cream-muted)';
                                  border = 'var(--color-burgundy)';
                                }

                                return (
                                  <button
                                    key={optIdx}
                                    type="button"
                                    disabled={submitted}
                                    onClick={() => handleSelectMcqOption(q.id, optIdx)}
                                    style={{
                                      textAlign: 'left',
                                      padding: '0.55rem 0.75rem',
                                      borderRadius: 'var(--radius-xs)',
                                      border: `1px solid ${border}`,
                                      backgroundColor: bg,
                                      cursor: submitted ? 'default' : 'pointer',
                                      color: 'var(--color-ink)',
                                      fontWeight: isChosen || (submitted && isCorrect) ? 600 : 400,
                                    }}
                                  >
                                    {String.fromCharCode(65 + optIdx)}. {opt}
                                  </button>
                                );
                              })}
                            </div>
                            {submitted && (
                              <div style={{ marginTop: '0.6rem', fontSize: '0.84rem', color: 'var(--color-wine)' }}>
                                <strong>Explanation:</strong> {q.explanation}{' '}
                                <span className="tag" style={{ marginLeft: '0.35rem', fontSize: '0.7rem' }}>
                                  {q.source_ref}
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : activeItem.item_type === 'flashcard' ? (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
                      <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>{activeItem.title}</h2>
                      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="tag">
                          Known: {Object.values(cardStatuses).filter((s) => s === 'known').length}
                        </span>
                        <span className="tag tag-burgundy">
                          Difficult: {Object.values(cardStatuses).filter((s) => s === 'difficult').length}
                        </span>
                        <button
                          type="button"
                          className={`btn btn-sm ${onlyDifficult ? 'btn-burgundy' : 'btn-outline'}`}
                          onClick={() => {
                            setOnlyDifficult((v) => !v);
                            setCardIndex(0);
                            setFlipped(false);
                          }}
                        >
                          {onlyDifficult ? 'Showing Difficult Only' : 'Review Difficult Cards'}
                        </button>
                      </div>
                    </div>

                    {!currentCard ? (
                      <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--color-ink-muted)' }}>
                        No cards marked as Difficult yet.
                      </div>
                    ) : (
                      <>
                        <div className="flashcard-stage" onClick={() => setFlipped((f) => !f)}>
                          <div className={`flashcard-inner ${flipped ? 'flipped' : ''}`}>
                            <div className="flashcard-face flashcard-front">
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: 'var(--color-ink-muted)' }}>
                                <span>PROMPT (Click to flip)</span>
                                <span>
                                  Card {safeIdx + 1} of {visibleCards.length}
                                </span>
                              </div>
                              <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.2rem', fontWeight: 700, color: 'var(--color-wine)', textAlign: 'center', padding: '1rem 0' }}>
                                {currentCard.front}
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span className="tag">{currentCard.source_ref}</span>
                                <span className="tag" style={{ textTransform: 'capitalize' }}>
                                  {cardStatuses[currentCard.id] || 'unseen'}
                                </span>
                              </div>
                            </div>

                            <div className="flashcard-face flashcard-back">
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: 'var(--color-beige)' }}>
                                <span>ANSWER (Click to flip back)</span>
                                <span>{currentCard.source_ref}</span>
                              </div>
                              <div style={{ fontSize: '1.05rem', lineHeight: 1.6, textAlign: 'center', padding: '1rem 0' }}>
                                {currentCard.back}
                              </div>
                              <div style={{ textAlign: 'right', fontSize: '0.76rem', color: 'var(--color-beige)' }}>
                                Card {safeIdx + 1} of {visibleCards.length}
                              </div>
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginTop: '0.9rem' }}>
                          <div style={{ display: 'flex', gap: '0.45rem' }}>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              onClick={() => {
                                setCardIndex((i) => Math.max(0, i - 1));
                                setFlipped(false);
                              }}
                              disabled={safeIdx === 0}
                            >
                              <ChevronLeft size={14} /> Previous
                            </button>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              onClick={() => setFlipped((f) => !f)}
                            >
                              <RotateCw size={14} /> Flip
                            </button>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              onClick={() => {
                                setCardIndex((i) => Math.min(visibleCards.length - 1, i + 1));
                                setFlipped(false);
                              }}
                              disabled={safeIdx >= visibleCards.length - 1}
                            >
                              Next <ChevronRight size={14} />
                            </button>
                          </div>

                          <div style={{ display: 'flex', gap: '0.45rem' }}>
                            <button
                              type="button"
                              className="btn btn-cream btn-sm"
                              onClick={() => markCardStatus('known')}
                            >
                              Mark Known
                            </button>
                            <button
                              type="button"
                              className="btn btn-burgundy btn-sm"
                              onClick={() => markCardStatus('difficult')}
                            >
                              Mark Difficult
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>{activeItem.title}</h2>

                    {(activeItem.payload.important_points || []).length > 0 && (
                      <div>
                        <h3 style={{ fontSize: '1rem' }}>Important Points</h3>
                        <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                          {activeItem.payload.important_points!.map((pt, i) => (
                            <li key={i} style={{ marginBottom: '0.3rem' }}>{pt}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {(activeItem.payload.short_notes || []).length > 0 && (
                      <div>
                        <h3 style={{ fontSize: '1rem' }}>Short Notes</h3>
                        <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                          {activeItem.payload.short_notes!.map((note, i) => (
                            <li key={i} style={{ marginBottom: '0.3rem' }}>{note}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {(activeItem.payload.key_definitions || []).length > 0 && (
                      <div>
                        <h3 style={{ fontSize: '1rem' }}>Key Definitions</h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                          {activeItem.payload.key_definitions!.map((def, i) => (
                            <div key={i} className="citation-card">
                              <strong style={{ color: 'var(--color-wine)' }}>{def.term}:</strong>{' '}
                              {def.definition}{' '}
                              <span className="tag" style={{ marginLeft: '0.35rem', fontSize: '0.7rem' }}>
                                {def.source_ref}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(activeItem.payload.topic_explanations || []).length > 0 && (
                      <div>
                        <h3 style={{ fontSize: '1rem' }}>Topic-Wise Explanations</h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                          {activeItem.payload.topic_explanations!.map((item, i) => (
                            <div key={i} className="citation-card">
                              <div style={{ fontWeight: 700, color: 'var(--color-burgundy)', marginBottom: '0.2rem' }}>
                                {item.topic}{' '}
                                <span className="tag" style={{ marginLeft: '0.35rem', fontSize: '0.7rem' }}>
                                  {item.source_ref}
                                </span>
                              </div>
                              <div>{item.explanation}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
