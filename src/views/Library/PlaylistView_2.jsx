


import { artUrl } from '../../utils/images';
import { ChevronUp as StageUpIcon, ChevronDown as StageDownIcon, Shuffle as ShuffleIcon } from 'lucide-react';

import { collaboratorStyleFor } from '../../utils/collaboratorStyle';


import { Skeleton, SkeletonHeader } from '../../components/Skeleton';

import { formatTime } from '../../utils/formatTime';
import { Play, X, LayoutPanelLeft, ArrowRight, Loader2, Disc3 } from 'lucide-react';
import LikeButton from '../../components/LikeButton';
import MoreButton from '../../components/MoreButton';
import UserChip from '../../components/UserChip';
import { rowButtonProps } from '../../utils/a11y';
import { getCollaboratorStyle } from '../../utils/collaboratorStyle';
import { isSameTrack, isUnplayable, unplayableWhy } from '../../utils/spotifyUri';
import { useSevenView, formatBatchDate, LIKED_POOL } from './useSevenView';

// One batch's worth of placeholder rows while earlier pages stream in
function BatchSkeleton() {
  return (
    <div className="w-full flex flex-col bg-neutral-900/50 border border-white/5 rounded-3xl overflow-hidden" aria-hidden="true" aria-busy="true">
      <div className="flex items-center gap-4 px-6 py-4 border-b border-white/10">
        <Skeleton className="w-10 h-10 rounded-full" />
        <Skeleton className="h-4 w-24" />
      </div>
      <div className="p-3 flex flex-col gap-1">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 px-3 py-2">
            <Skeleton className="w-10 h-10 rounded-md" />
            <div className="flex-1 space-y-2"><Skeleton className="h-3.5 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function PlaylistView_2() {
  const {
    token, activePlaylistId, playlists, profile, addStagedTrack, removeStagedTrack, setStagedSeven, navigateToArtist, navigateToAlbum, updateSeven, openTrackMenu, stagedSeven, currentPlayingTrack, isCurrentTrackPaused, isShuffled, isMobile, playFromTop, shufflePlay, playlist, view, stillLoading, isWorkspaceOpen, setIsWorkspaceOpen, workspacePane, setWorkspacePane, poolPlaylist, poolError, setPoolError, setPoolAttempt, poolQuery, setPoolQuery, poolNeedle, poolMatches, isPublishing, publishError, thisSeven, poolPlaylistId, setPoolPlaylistId, crossSevenHistory, draggedIdx, setDraggedIdx, dragOverIdx, setDragOverIdx, collaborators, loadError, partnerSevens, isCheckingHistory, crossSevenMatches, partnerDisplayName, chunks, mainPlaylistUris, handlePublishSeven, handleTrackSelect, turnIndicator, playPoolTrack
  } = useSevenView();

  if (loadError?.id === activePlaylistId && !playlist) return <p className="text-neutral-400 text-lg mt-8 px-8">{loadError.message}</p>;
  if (!view) {
    return (
      <div className="flex flex-col pb-8 mt-2 md:mt-6 px-2 md:px-8">
        <SkeletonHeader />
        <BatchSkeleton />
      </div>
    );
  }

  // ==========================================
  // VIEW: 3-PANE WORKSPACE
  // ==========================================
  // Home's banner can ask for the workspace before the Seven has loaded; the page view's
  // skeleton covers that gap
  if (isWorkspaceOpen && playlist) {
    const reversedMainItems = [...playlist.tracks.items].reverse();

    return (
      <div className="flex flex-col lg:h-[calc(90vh-140px)] w-full px-2 md:px-6 pt-2 pb-6 lg:overflow-hidden">
        <div className="flex items-center justify-between gap-3 mb-3 md:mb-6 shrink-0">
          <div className="min-w-0">
            <h1 className="text-xl md:text-4xl font-extrabold text-white tracking-tighter truncate">{playlist.name} <span className="text-neutral-500 font-semibold">Workspace</span></h1>
            <p className="text-sm md:text-base text-neutral-400 font-medium md:mt-1">{turnIndicator}</p>
          </div>
          <button
            type="button"
            onClick={() => setIsWorkspaceOpen(false)}
            aria-label="Close workspace"
            className="flex items-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-white w-10 h-10 lg:w-auto lg:h-auto justify-center lg:px-4 lg:py-2 rounded-full text-sm font-bold transition-colors shrink-0"
          >
            <X className="w-4 h-4" /> <span className="hidden lg:inline">Close Workspace</span>
          </button>
        </div>

        {/* Narrow screens: one pane at a time */}
        <div role="tablist" aria-label="Workspace panes" className="lg:hidden flex rounded-full bg-neutral-900 border border-neutral-800 p-1 mb-3 shrink-0">
          {[['playlist', 'Playlist'], ['staging', `Staging ${stagedSeven.length}/7${stagedSeven.length > 7 ? '+' : ''}`], ['pool', 'Pool']].map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={workspacePane === id}
              onClick={() => setWorkspacePane(id)}
              className={`flex-1 rounded-full py-1.5 text-xs md:text-sm font-bold transition-colors ${workspacePane === id ? 'bg-white text-black' : 'text-neutral-400'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 flex-1 min-h-0 lg:overflow-hidden">

          {/* PANE 1: MAIN PLAYLIST */}
          <div className={`${workspacePane === 'playlist' ? 'flex' : 'hidden'} lg:flex flex-col max-h-[65dvh] lg:max-h-none lg:h-full bg-neutral-900 border border-neutral-800 rounded-3xl overflow-hidden shadow-2xl min-h-0`}>
            <div className="p-4 border-b border-neutral-800 bg-black/20 shrink-0">
              <h2 className="font-bold text-white tracking-wide">{playlist.name}</h2>
              <p className="text-xs text-neutral-500">{playlist.tracks.total} total tracks</p>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1 min-h-0 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
              {reversedMainItems.map((item, idx) => {
                const adderId = item.added_by?.id;
                const prevAdderId = reversedMainItems[idx - 1]?.added_by?.id;
                const nextAdderId = reversedMainItems[idx + 1]?.added_by?.id;
                
                const isFirst = adderId !== prevAdderId;
                const isLast = adderId !== nextAdderId;

                let radiusClass;
                let marginClass = '';
                
                if (isFirst && isLast) {
                  radiusClass = 'rounded-lg';
                  marginClass = 'my-1';
                } else if (isFirst) {
                  radiusClass = 'rounded-t-lg rounded-b-none';
                  marginClass = 'mt-1';
                } else if (isLast) {
                  radiusClass = 'rounded-b-lg rounded-t-none';
                  marginClass = 'mb-1';
                } else {
                  radiusClass = 'rounded-none';
                }

                return (
                  <div 
                    key={`${item.track.id}-${idx}`} 
                    style={getCollaboratorStyle(adderId, true, isFirst, isLast, true)}
                    className={`flex items-center gap-3 p-1.5 group transition-colors hover:bg-white/10 ${radiusClass} ${marginClass}`}
                  >
                    <span className="text-xs font-bold text-neutral-600 w-6 text-center shrink-0">
                      {reversedMainItems.length - idx}
                    </span>
                    <img src={artUrl(item.track.album.images, 32)} width="32" height="32" loading="lazy" decoding="async" className="w-8 h-8 rounded shrink-0 shadow-sm object-cover" alt="" />
                    <div className="flex flex-col truncate flex-1 pr-2">
                      <span className="text-sm font-medium text-white truncate">{item.track.name}</span>
                      <span className="text-xs text-neutral-500 truncate">{item.track.artists.map(a => a.name).join(', ')}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* PANE 2: 7UP STAGING AREA (DRAG & DROP, PERFECT FLEX-FIT) */}
          <div className={`${workspacePane === 'staging' ? 'flex' : 'hidden'} lg:flex flex-col lg:h-full bg-brand-gradient/10 border border-[var(--brand-mid)]/30 rounded-3xl overflow-hidden shadow-[0_0_40px_rgba(249,19,98,0.1)] relative min-h-0`}>
            <div className="p-4 border-b border-[var(--brand-mid)]/20 bg-black/40 flex justify-between items-center shrink-0">
              <div className="min-w-0">
                <h2 className="font-bold text-white tracking-wide text-brand-gradient">7up Staging</h2>
                {publishError ? (
                  <p className="text-xs text-red-400 font-medium leading-snug">{publishError}</p>
                ) : (
                  <p className="text-xs text-[var(--brand-light)]">{stagedSeven.length}/7 Selected{stagedSeven.length > 7 ? ` · ${stagedSeven.length - 7} over seven` : ''}</p>
                )}
              </div>
              <button 
                disabled={stagedSeven.length < 7 || isPublishing}
                onClick={handlePublishSeven}
                className="bg-brand-gradient text-white px-4 py-1.5 rounded-full text-sm font-bold shadow-brand-glow disabled:opacity-30 disabled:grayscale transition-opacity flex items-center gap-2"
              >
                {isPublishing ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Publish Seven'}
              </button>
            </div>
            {/* past seven the list scrolls; the batch can be longer, with a warning (27 Nov) */}
            <div className={`flex-1 flex flex-col gap-2 p-4 min-h-0 ${stagedSeven.length >= 7 ? 'overflow-y-auto' : 'overflow-hidden'}`}>
              {Array.from({ length: Math.max(7, stagedSeven.length + 1) }).map((_, idx) => {
                const track = stagedSeven[idx];
                // Same splice the drop handler below performs, driven by a button instead
                const moveStaged = (from, delta) => {
                  const to = from + delta;
                  if (to < 0 || to >= stagedSeven.length) return;
                  const newStaged = [...stagedSeven];
                  const [movedItem] = newStaged.splice(from, 1);
                  newStaged.splice(to, 0, movedItem);
                  setStagedSeven(newStaged, activePlaylistId);
                };
                const isDraggingThis = draggedIdx === idx;
                const isDragOver = dragOverIdx === idx;

                return (
                  <div
                    // Keyed by the track, not the slot: this is the one list in the app that
                    // genuinely reorders, and an index key made React reuse the wrong DOM node
                    key={track?.uri || `empty-slot-${idx}`}
                    draggable={!!track}
                    onDragStart={(e) => {
                      if (track) {
                        setDraggedIdx(idx);
                        e.dataTransfer.effectAllowed = 'move';
                      }
                    }}
                    onDragEnter={() => setDragOverIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDragLeave={() => setDragOverIdx(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverIdx(null);
                      if (draggedIdx === null) return;
                      
                      let targetIdx = idx;
                      if (targetIdx >= stagedSeven.length) targetIdx = stagedSeven.length; 
                      
                      if (draggedIdx === targetIdx) {
                        setDraggedIdx(null);
                        return;
                      }
                      
                      const newStaged = [...stagedSeven];
                      const [movedItem] = newStaged.splice(draggedIdx, 1);
                      newStaged.splice(targetIdx, 0, movedItem);
                      
                      setStagedSeven(newStaged, activePlaylistId);
                      setDraggedIdx(null);
                    }}
                    className={`${track ? 'h-14 lg:h-auto lg:flex-1 lg:max-h-[72px] animate-fade-in' : 'h-9 lg:h-auto lg:flex-1 lg:max-h-[72px]'} ${stagedSeven.length >= 7 ? 'shrink-0 lg:min-h-[52px]' : 'min-h-0'} flex items-center gap-3 lg:gap-4 px-3 py-1 lg:py-1.5 rounded-2xl border transition-[colors,opacity,transform] duration-150 ${
                      track
                        ? 'bg-white/10 border-white/20 hover:bg-white/20 cursor-grab active:cursor-grabbing'
                        : 'bg-black/20 border-dashed border-white/10'
                    } ${isDraggingThis ? 'opacity-40 scale-95' : 'opacity-100 scale-100'} ${isDragOver ? 'border-[var(--brand-mid)] bg-[var(--brand-mid)]/10' : ''}`}
                  >
                    <span title={idx >= 7 ? 'Over seven: it still goes in if you publish' : undefined} className={`text-lg font-bold w-4 text-center shrink-0 ${idx >= 7 ? 'text-amber-300/80' : track ? 'text-white' : 'text-neutral-700'}`}>{idx + 1}</span>
                    {track ? (
                      <>
                        <img src={artUrl(track.album.images, 40)} width="40" height="40" decoding="async" className="w-10 h-10 rounded-md shadow-md shrink-0 pointer-events-none object-cover" alt="" />
                        <div className="flex flex-col justify-center truncate flex-1 pointer-events-none">
                          <span className="text-sm font-bold text-white truncate">{track.name}</span>
                          <span className="text-xs text-neutral-400 truncate">{track.artists.map(a => a.name).join(', ')}</span>
                        </div>
                        {/* Touch screens can't drag the slots; nudge one step instead */}
                        <div className="hidden pointer-coarse:flex items-center shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            aria-label="Move up"
                            onClick={(e) => { e.stopPropagation(); moveStaged(idx, -1); }}
                            className="w-9 h-9 rounded-full flex items-center justify-center text-white/70 active:bg-white/10 disabled:opacity-20"
                          >
                            <StageUpIcon className="w-5 h-5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx >= stagedSeven.length - 1}
                            aria-label="Move down"
                            onClick={(e) => { e.stopPropagation(); moveStaged(idx, 1); }}
                            className="w-9 h-9 rounded-full flex items-center justify-center text-white/70 active:bg-white/10 disabled:opacity-20"
                          >
                            <StageDownIcon className="w-5 h-5" />
                          </button>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            removeStagedTrack(track.uri, activePlaylistId);
                          }}
                          className="p-1.5 rounded-full hover:bg-red-500/20 text-white/50 hover:text-red-500 transition-colors z-10 cursor-pointer shrink-0"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <div className="flex items-center gap-4 text-neutral-600 pointer-events-none w-full h-full lg:py-1">
                        <div className="hidden lg:flex w-10 h-10 rounded-md border-2 border-dashed border-neutral-700 items-center justify-center shrink-0">
                          <Disc3 className="w-4 h-4 opacity-50" />
                        </div>
                        <span className="text-xs lg:text-sm font-medium">Empty slot</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* PANE 3: POOL PLAYLIST */}
          <div className={`${workspacePane === 'pool' ? 'flex' : 'hidden'} lg:flex flex-col h-[65dvh] lg:h-full bg-neutral-900 border border-neutral-800 rounded-3xl overflow-hidden shadow-2xl min-h-0`}>
            <div className="p-4 border-b border-neutral-800 bg-black/20 flex flex-col gap-2 shrink-0">
              <select 
                value={poolPlaylistId} 
                onChange={(e) => setPoolPlaylistId(e.target.value)}
                className="bg-black/50 border border-white/10 text-white text-sm rounded-lg px-3 py-2 outline-none focus:border-[var(--brand-mid)] w-full font-bold"
              >
                <option value="">-- Select your Pool Playlist --</option>
                <option value={LIKED_POOL}>Liked Songs</option>
                {playlists.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              {poolPlaylistId && (
                <input
                  type="search"
                  value={poolQuery}
                  onChange={(e) => setPoolQuery(e.target.value)}
                  placeholder="Find a song in the pool"
                  aria-label="Find a song in the pool"
                  className="bg-black/50 border border-white/10 text-white text-sm rounded-lg px-3 py-2 outline-none focus:border-[var(--brand-mid)] w-full placeholder:text-neutral-500"
                />
              )}

              {/* Why tracks below might be dimmed */}
              {!thisSeven?.partnerId ? (
                <p className="text-[11px] font-medium text-amber-400/80 leading-snug">
                  No partner set for this Seven, so tracks you've already sent them elsewhere can't be flagged. Set one in Sevens settings.
                </p>
              ) : isCheckingHistory ? (
                <p className="text-[11px] font-medium text-neutral-500 flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" /> Checking what you've already sent {partnerDisplayName}…
                </p>
              ) : null}
              {/* "USED" is judged against what has loaded; until the older batches are in, a
                  song from early in the Seven could still pass */}
              {playlist?.tracks?.loadedFrom > 0 && (
                <p className="text-[11px] font-medium text-amber-300/90 leading-snug">
                  Still loading the older batches, so "USED" may miss songs from early in this Seven for a moment.
                </p>
              )}
              {!thisSeven?.partnerId || isCheckingHistory ? null : partnerSevens.length > 0 ? (
                <p className="text-[11px] font-medium text-neutral-500 leading-snug">
                  Cross-checked against {crossSevenHistory.checked ?? partnerSevens.length} other Seven{(crossSevenHistory.checked ?? partnerSevens.length) === 1 ? '' : 's'} with {partnerDisplayName}.
                  {crossSevenHistory.failed ? <span className="text-amber-300"> {crossSevenHistory.failed} couldn't be read.</span> : null}
                </p>
              ) : null}
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1 min-h-0 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
              {!poolPlaylistId ? (
                <div className="h-full flex items-center justify-center text-neutral-500 text-sm font-medium p-8 text-center">
                  Select your potential songs playlist above to start drafting.
                </div>
              ) : poolError && !poolPlaylist ? (
                <div className="h-full flex flex-col items-center justify-center gap-3 text-neutral-400 text-sm font-medium p-8 text-center">
                  {poolError}
                  <button type="button" onClick={() => { setPoolError(''); setPoolAttempt((n) => n + 1); }} className="rounded-full border border-white/15 px-4 py-1.5 text-xs font-semibold text-white hover:bg-white/5">Try again</button>
                </div>
              ) : !poolPlaylist ? (
                <div className="h-full flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-neutral-500" /></div>
              ) : poolNeedle && !poolPlaylist.tracks.items.some((i) => i.track && poolMatches(i.track)) ? (
                <p className="h-full flex items-center justify-center text-neutral-500 text-sm font-medium p-8 text-center">No songs in the pool match "{poolQuery.trim()}".</p>
              ) : (
                poolPlaylist.tracks.items.map((item, idx) => {
                  if (!item.track || !poolMatches(item.track)) return null;
                  const isDuplicate = mainPlaylistUris.has(item.track.uri);
                  const isStaged = stagedSeven.some(t => t.uri === item.track.uri);
                  const isCurrentTrack = isSameTrack(item.track, currentPlayingTrack);
                  // Already given to this same partner on one of your other Sevens. Not blocked --
                  // just pushed into the background, with the reason spelled out on the row.
                  const sentBefore = !isDuplicate ? crossSevenMatches[item.track.uri] : null;
                  
                  let stateClasses = "hover:bg-white/5 cursor-pointer";
                  if (sentBefore) stateClasses = "opacity-40 hover:opacity-100 hover:bg-white/5 cursor-pointer";
                  if (isDuplicate) stateClasses = "border border-red-500/50 bg-red-500/10 cursor-not-allowed opacity-50";
                  if (isStaged) stateClasses = "opacity-30 cursor-not-allowed bg-black/50";

                  return (
                    <div 
                      key={`${item.track.id}-${idx}`} 
                      onClick={() => {
                        if (!isDuplicate && !isStaged) addStagedTrack(item.track, activePlaylistId);
                      }}
                      className={`flex items-center gap-3 p-1.5 rounded-xl transition-colors group/poolrow ${stateClasses}`}
                    >
                      <div 
                        className="relative w-8 h-8 rounded shadow-sm shrink-0 overflow-hidden cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!token || !poolPlaylist) return;
                          playPoolTrack(item.track);
                        }}
                      >
                        <img src={artUrl(item.track.album.images, 40)} width="40" height="40" loading="lazy" decoding="async" className="w-full h-full object-cover" alt="" />
                        <div className={`absolute inset-0 bg-black/60 flex items-center justify-center transition-opacity ${isCurrentTrack ? 'opacity-100' : 'opacity-0 group-hover/poolrow:opacity-100'}`}>
                          {isCurrentTrack && !isCurrentTrackPaused ? (
                            <span className="text-[var(--brand-mid)] font-bold text-[10px] animate-pulse">🔊</span>
                          ) : (
                            <Play className="w-3.5 h-3.5 text-white fill-current ml-0.5" />
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col truncate flex-1">
                        <span className={`text-sm font-bold truncate ${isDuplicate ? 'text-red-400' : (isCurrentTrack ? 'text-brand-gradient' : 'text-white')}`}>
                          {item.track.name}
                        </span>
                        <span className="text-xs text-neutral-500 truncate">{item.track.artists.map(a => a.name).join(', ')}</span>
                        {sentBefore && (
                          <span className="text-[10px] font-medium text-amber-400/90 truncate">
                            Already sent to {partnerDisplayName} in {sentBefore.playlistName}
                          </span>
                        )}
                      </div>
                      {isDuplicate && <span className="text-[10px] font-bold text-red-500 uppercase tracking-widest px-2 shrink-0">Used</span>}
                      {isStaged && <span className="text-[10px] font-bold text-[var(--brand-mid)] uppercase tracking-widest px-2 shrink-0">Staged</span>}
                      {!isDuplicate && !isStaged && <ArrowRight className="w-4 h-4 text-white/30 shrink-0 mr-2" />}
                    </div>
                  );
                })
              )}
            </div>
          </div>

        </div>
      </div>
    );
  }

  // ==========================================
  // VIEW: HORIZONTAL SCROLL (REVERSE CHRONOLOGICAL)
  // ==========================================
  return (
    <div className="flex flex-col w-full pb-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between @max-3xl:flex-col @max-3xl:items-start gap-3 md:gap-4 mb-4 mt-2 md:mt-6 px-2 md:px-8 select-none shrink-0">
        <div className="flex items-center md:items-end gap-4 md:gap-6 min-w-0">
          {view.images?.length > 0 ? (
            <img src={view.images[0].url} alt={view.name} className="w-20 h-20 md:w-32 md:h-32 shadow-2xl shadow-black/50 rounded-xl object-cover shrink-0" />
          ) : (
            <div className="w-20 h-20 md:w-32 md:h-32 bg-neutral-800 flex items-center justify-center text-4xl shadow-2xl rounded-xl shrink-0"> 🎵 </div>
          )}
          <div className="min-w-0">
            <p className="hidden md:flex text-xs font-bold text-neutral-400 uppercase tracking-widest mb-2 items-center gap-2">
              The Seven
            </p>
            <h1 className="text-2xl md:text-5xl @max-3xl:text-4xl font-extrabold text-white tracking-tighter mb-1 md:mb-2 break-words line-clamp-2 md:line-clamp-none">{view.name}</h1>
            <p className="text-neutral-400 text-sm font-medium flex items-center gap-2 flex-wrap">
              {thisSeven && (
                // On the phone the Active switch lives here so the toolbar stays one row
                <button
                  type="button"
                  onClick={() => updateSeven(activePlaylistId, { active: !thisSeven.active })}
                  aria-pressed={thisSeven.active}
                  className={`md:hidden inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider border ${thisSeven.active ? 'border-[var(--brand-mid)]/50 bg-[var(--brand-mid)]/15 text-white' : 'border-white/15 bg-white/5 text-neutral-400'}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${thisSeven.active ? 'bg-[var(--brand-mid)]' : 'bg-neutral-500'}`} />
                  {thisSeven.active ? 'Active' : 'Finished'}
                </button>
              )}
              <span>{chunks.length === 0 && stillLoading ? `Loading… • ${view.tracks.total} songs` : `${turnIndicator} • ${chunks.length} ${chunks.length === 1 ? 'batch' : 'batches'}`}</span>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 md:gap-3 shrink-0">
          {thisSeven && (
            <button
              type="button"
              onClick={() => updateSeven(activePlaylistId, { active: !thisSeven.active })}
              aria-pressed={thisSeven.active}
              title={thisSeven.active ? 'Mark this Seven as finished' : 'Mark this Seven as active'}
              className={`hidden md:flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold uppercase tracking-wider border transition-colors ${thisSeven.active ? 'border-[var(--brand-mid)]/50 bg-[var(--brand-mid)]/15 text-white' : 'border-white/15 bg-white/5 text-neutral-400 hover:text-white'}`}
            >
              <span className={`w-2 h-2 rounded-full ${thisSeven.active ? 'bg-[var(--brand-mid)]' : 'bg-neutral-500'}`} />
              {thisSeven.active ? 'Active' : 'Finished'}
            </button>
          )}
          <button
            type="button"
            onClick={() => (isShuffled ? shufflePlay() : playFromTop())}
            aria-label={`Play ${view.name}`}
            className="w-12 h-12 bg-brand-gradient text-white rounded-full flex items-center justify-center hover:scale-105 active:scale-95 transition-transform shadow-xl shrink-0"
          >
            <Play className="w-5 h-5 fill-current ml-0.5" />
          </button>
          <button
            type="button"
            onClick={shufflePlay}
            aria-label="Shuffle play"
            title="Shuffle play"
            className={`w-11 h-11 flex items-center justify-center rounded-full hover:scale-110 active:scale-95 transition-all ${isShuffled ? 'text-[var(--brand-mid)]' : 'text-neutral-400 hover:text-white'}`}
          >
            <ShuffleIcon className="w-6 h-6" />
          </button>
          <button
            type="button"
            onClick={() => setIsWorkspaceOpen(true)}
            disabled={!playlist}
            className="flex-1 md:flex-none justify-center flex items-center gap-2 rounded-full bg-white px-4 py-2.5 md:px-5 text-xs md:text-sm font-bold text-black disabled:opacity-50 hover:bg-neutral-200 hover:scale-105 transition-all shadow-xl shrink-0"
          >
            <LayoutPanelLeft className="w-4 h-4" /> Open Workspace
          </button>
        </div>
      </div>

      {/* Batches, newest first, in a grid that scrolls with the page */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] items-start gap-4 md:gap-6 px-2 md:px-8 pt-2 md:pt-4">
        {chunks.map((chunk, chunkIdx) => {
          const collaborator = collaborators[chunk.adderId];
          const displayName = collaborator?.display_name || chunk.adderId || 'Unknown';

          return (
            <div 
              key={chunkIdx} 
              // Added group/batch and responsive hover widths to expand on hover
              // A fixed card width on wide screens: one long title no longer widens the whole
              // batch, and seven rows have room instead of being squashed to fit
              className="group/batch w-full flex flex-col bg-neutral-900/70 border border-white/5 rounded-3xl overflow-hidden shadow-xl animate-fade-in"
            >
              {/* Batch Header (User Profile) */}
              <div className="flex justify-between items-center px-6 py-4 border-b border-white/10 bg-black/30 shrink-0">
                {/* The person's page, as the ordinary playlist view links collaborators */}
                <UserChip userId={chunk.adderId} fallbackName={displayName} size="md" className="min-w-0" />
                {chunk.addedAt && (
                  <span className="text-xs font-medium text-neutral-500 tabular-nums shrink-0 ml-3">{formatBatchDate(chunk.addedAt)}</span>
                )}
              </div>
              
              <div className="p-2 md:p-3 flex flex-col gap-1">
                {chunk.tracks.map((item, idx) => {
                  if (!item.track) return null;
                  const track = item.track;
                  const isCurrentTrack = isSameTrack(track, currentPlayingTrack);
                  
                  const isFirst = idx === 0;
                  const isLast = idx === chunk.tracks.length - 1;

                  let radiusClass;
                  let marginClass = '';
                  
                  if (isFirst && isLast) {
                    radiusClass = 'rounded-xl';
                    marginClass = 'my-1';
                  } else if (isFirst) {
                    radiusClass = 'rounded-t-xl rounded-b-none';
                    marginClass = 'mt-1';
                  } else if (isLast) {
                    radiusClass = 'rounded-b-xl rounded-t-none';
                    marginClass = 'mb-1';
                  } else {
                    radiusClass = 'rounded-none';
                  }

                  return (
                    <div 
                      key={track.id + idx}
                      onClick={() => handleTrackSelect(track.uri)}
                      {...rowButtonProps(() => handleTrackSelect(track.uri))}
                      onContextMenu={(e) => openTrackMenu(e, track)}
                      style={collaboratorStyleFor(chunk.adderId, true, isFirst, isLast, isMobile)}
                      aria-disabled={isUnplayable(track, profile?.country) || undefined}
                      title={isUnplayable(track, profile?.country) ? unplayableWhy(track, profile?.country) : undefined}
                      // Rows keep their natural height; they used to be flex-1 min-h-0 and got
                      // squashed and clipped whenever seven didn't fit the card
                      className={`min-h-[52px] shrink-0 flex items-center gap-2.5 md:gap-3 px-2 md:px-3 py-1.5 group/track text-sm cursor-pointer hover:bg-white/10 transition-colors ${radiusClass} ${marginClass} ${isUnplayable(track, profile?.country) ? 'opacity-45' : ''}`}
                    >
                      {/* 1. Play / Number Indicator */}
                      <div className="text-neutral-400 w-5 h-5 flex items-center justify-center shrink-0">
                        {isCurrentTrack && !isCurrentTrackPaused ? (
                          <span className="text-[var(--brand-mid)] font-bold animate-pulse">🔊</span>
                        ) : (
                          <>
                            <span className={`group-hover/track:hidden text-xs ${isCurrentTrack ? 'text-brand-gradient font-bold' : ''}`}>
                              {idx + 1}
                            </span>
                            <Play className="w-3.5 h-3.5 text-white hidden group-hover/track:block fill-current" />
                          </>
                        )}
                      </div>
                      
                      {/* 2. Album Art - Locked to fixed dimensions to prevent clipping */}
                      <div className="w-10 h-10 rounded-md overflow-hidden flex-shrink-0 shadow-sm relative">
                        {track.album?.images?.[0]?.url ? (
                          <img src={artUrl(track.album.images, 40)} alt={track.name} width="40" height="40" loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-cover" />
                        ) : (
                          <div className="absolute inset-0 w-full h-full bg-neutral-800 flex items-center justify-center">🎵</div>
                        )}
                      </div>

                      {/* 3. Title & Artist */}
                      <div className="flex flex-col justify-center truncate flex-1 min-w-0 pr-2">
                        <span className={`font-bold text-sm truncate ${isCurrentTrack ? 'text-brand-gradient' : 'text-white'}`}>
                          {track.name}
                        </span>
                        <div className="text-neutral-400 text-xs truncate flex items-center gap-1">
                          {track.artists.map((artist, aIdx) => (
                            <span key={artist.id || aIdx} className="inline-flex items-center">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (artist.id) navigateToArtist(artist.id);
                                }}
                                className="hover:underline hover:text-white transition-colors text-left truncate pointer-coarse:pointer-events-none"
                              >
                                {artist.name}
                              </button>
                              {aIdx < track.artists.length - 1 && <span className="mr-1">,</span>}
                            </span>
                          ))}
                          {/* Album on the same line on wide screens; the phone has no room for it */}
                          {track.album?.name && (
                            <span className="hidden md:contents">
                              <span className="mx-1 text-neutral-600 shrink-0">•</span>
                              {track.album.id ? (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); navigateToAlbum(track.album.id); }}
                                  className="hover:underline hover:text-white transition-colors text-left truncate min-w-0 pointer-coarse:pointer-events-none"
                                >
                                  {track.album.name}
                                </button>
                              ) : (
                                <span className="truncate min-w-0">{track.album.name}</span>
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                      
                      {/* 4. Like Button */}
                      <div className="flex justify-center items-center h-full w-8 shrink-0" onClick={e => e.stopPropagation()}>
                         <LikeButton trackId={track.id} />
                      </div>

                      {/* 6. Runtime */}
                      <span className="hidden md:flex items-center justify-end text-neutral-500 text-xs font-medium pr-1 h-full w-10 shrink-0">
                        {formatTime(track.duration_ms)}
                      </span>
                      <MoreButton onOpen={(e) => openTrackMenu(e, track)} />
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
        {stillLoading && <BatchSkeleton />}
      </div>
    </div>
  );
}