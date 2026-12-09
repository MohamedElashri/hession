import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from './components/Markdown.jsx';
import SessionSearch from './components/SessionSearch.jsx';
import SessionReview from './components/SessionReview.jsx';
import { ARCHIVE_LABELS, normalizeWorkLink } from './session-review.js';
import TranscriptPagination from './components/TranscriptPagination.jsx';
import ReadingControls, { PanelResize } from './components/ReadingControls.jsx';
import { applyReadingWidths, createReadingLayout } from './reading-layout.js';
import { createLibraryRefresh } from './library-refresh.js';
import DeveloperSearch from './components/DeveloperSearch.jsx';
import MessageBookmarks, { MessageBookmarkButton } from './components/MessageBookmarks.jsx';
import OptionFilter from './components/OptionFilter.jsx';
import {
  Archive, ArrowRight, Bookmark, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Code2,
  Copy, Download, FileCode2, Folder, GitBranch, Laptop, Layers3,
  ListFilterPlus,
  LoaderCircle, Menu, MessageSquareText, PanelLeftClose, Plus, RefreshCw, Search,
  Server, Sparkles, Square, Star, Tag, Terminal, TrendingUp, User, X,
} from 'lucide-react';
import { api, hasTauriRuntime } from './api.js';
import { save } from '@tauri-apps/plugin-dialog';
import { exportFilename, transcriptFormats } from './export.js';
import { BRAND, READY_EVENT, storageKey } from './brand.js';
import { listen } from '@tauri-apps/api/event';
import ExportSelect from './components/ExportSelect.jsx';
import TranscriptExportDialog from './components/TranscriptExportDialog.jsx';
import SyncMenu from './components/SyncMenu.jsx';
import BrandMark from './components/BrandMark.jsx';
import SettingsButton from './components/SettingsButton.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import SavedSearches from './components/SavedSearches.jsx';
import { BranchSessions, QuickLook, QuickLookButton } from './components/SessionNavigationRead.jsx';
import { readSavedSearches, savedSearchFilters, writeSavedSearches } from './saved-searches.js';
import ShortcutHelp from './components/ShortcutHelp.jsx';
import { createCommandRegistry, createNavigationCommands, focusAfterRender, isMacPlatform, keyboardEventContext, moveRegionFocus, SESSION_ITEM_SELECTOR, shortcutLabel } from './commands.js';
import { createLiveCommands } from './live-state.js';
import useAppearance from './useAppearance.js';
import useIndexing from './useIndexing.js';
import IndexingControl from './components/IndexingControl.jsx';
import { Conversation, PromptIndex } from './components/Conversation.jsx';
import ToolActivity, { TextPanel } from './components/ToolActivity.jsx';
import { readNavigation, writeNavigation } from './navigation.js';
import DateFilter from './components/DateFilter.jsx';
import ModelFilter from './components/ModelFilter.jsx';
import BranchFilter from './components/BranchFilter.jsx';
import ToolFilter from './components/ToolFilter.jsx';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles/base.css';
import './styles/app.css';
import './styles/components.css';
import './styles/reading-layout.css';
import { buildConversation, hasToolActivity, isSessionEvent, transcriptParts } from './transcript.js';

import { parseDate, filterSince, calendarDayDifference } from './dates.js';
import { agentColors, familyLabel, shortPath } from './labels.js';

const PAGE_SIZE=20;
function matchesTranscriptToken(readToken, targetToken) {
  if (!targetToken) return true;
  if (targetToken.startsWith('b1:')) {
    const fields = readToken?.split(':');
    return fields?.[0] === 's1' && ('b1:' + fields.slice(1,7).join(':')) === targetToken;
  }
  return Boolean(readToken?.startsWith(targetToken + ':reading2:'));
}
const ARCHIVE_OPTIONS=Object.entries(ARCHIVE_LABELS).filter(([value])=>value!=='active').map(([value,label])=>({value,label}));
const AnalyticsView=lazy(()=>import('./Analytics.jsx'));
const ProjectsView=lazy(()=>import('./ProjectsView.jsx'));
const SettingsDialog=lazy(()=>import('./components/SettingsDialog.jsx'));
const ContinuationDialog=lazy(()=>import('./components/ContinuationDialog.jsx'));
const LiveView=lazy(()=>import('./components/LiveView.jsx'));
const DETAIL_PAGE_SIZE=100; // Bound retained transcript data; search jumps use this same window.
// Maps the metadata endpoint suffix used by loadMeta to its Tauri command.
const META_COMMANDS={
  agents:'get_agents',
  projects:'get_projects',
  stats:'get_stats',
  facets:'get_facets',
  'sync/checkpoints':'get_sync_checkpoints',
};
const relativeAgo=(value,now=Date.now())=>{if(!value)return 'never';const d=parseDate(value);if(!d||isNaN(d.getTime()))return 'never';const minutes=Math.max(0,Math.floor((now-d.getTime())/60000));if(minutes<1)return 'just now';if(minutes<60)return `${minutes} minute${minutes===1?'':'s'} ago`;const hours=Math.floor(minutes/60);if(hours<24)return `${hours} hour${hours===1?'':'s'} ago`;const days=Math.floor(hours/24);return `${days} day${days===1?'':'s'} ago`;};
const formatSyncTime=(value,now)=>{if(!value)return 'Never';const d=parseDate(value);if(!d||isNaN(d.getTime()))return 'Never';return `${d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})} (${relativeAgo(d,now)})`;};
const relativeDate=(s)=>{if(!s)return 'Date unavailable';const d=parseDate(s),now=new Date();if(!d)return 'Date unavailable';const days=calendarDayDifference(d,now);if(days===0)return `Today · ${d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}`;if(days===1)return 'Yesterday';if(days>=0&&days<7)return d.toLocaleDateString([],{weekday:'long'});return d.toLocaleDateString([],{month:'short',day:'numeric',year:d.getFullYear()!==now.getFullYear()?'numeric':undefined});};
// A user-role entry with text, as opposed to a tool result logged under the user role.
const isTypedPrompt=e=>e.role==='user'&&(e.parts||[]).some(p=>p.kind==='text'&&p.text);

function App({indexingObserver=null,onOpenFiles=null}={}){
  useEffect(()=>{window.dispatchEvent(new Event(READY_EVENT));},[]);
  const [sessions,setSessions]=useState([]),[total,setTotal]=useState(0),[agents,setAgents]=useState([]),[projects,setProjects]=useState([]);
  const [syncCheckpoints,setSyncCheckpoints]=useState([]),[syncMenuOpen,setSyncMenuOpen]=useState(false);
  const [stats,setStats]=useState({sessions:0,entries:0,agents:0,files:0}),[loadedDetail,setDetail]=useState(null);
  const [expandedTranscript,setExpandedTranscript]=useState(null);
  const [entryRead,setEntryRead]=useState(null);
  const entryReadPending=useRef(false);
  const detail=useMemo(()=>expandedTranscript&&expandedTranscript.token===loadedDetail?.readToken
    ? {...loadedDetail,entries:loadedDetail.entries.map(entry=>entry.id===expandedTranscript.entry.id?expandedTranscript.entry:entry)}
    : loadedDetail,[loadedDetail,expandedTranscript]);
  const [searchEngine,setSearchEngine]=useState(()=>{try{return localStorage.getItem(storageKey('search-engine'))==='legacy'?'legacy':'developer';}catch{return 'developer';}});
  const [developerResultMode,setDeveloperResultMode]=useState('sessions');
  const [savedSearches,setSavedSearches]=useState(readSavedSearches);
  const [savedSearchesOpen,setSavedSearchesOpen]=useState(false);
  const [savedSearchRun,setSavedSearchRun]=useState(0);
  const [quickLookId,setQuickLookId]=useState(null);
  const [branchSessionsId,setBranchSessionsId]=useState(null);
  const [sourceJump,setSourceJump]=useState(null),[searchRevision,setSearchRevision]=useState(0);
  const [query,setQuery]=useState(''),[agentFilter,setAgentFilter]=useState(''),[projectFilter,setProjectFilter]=useState('');
  // '' = every machine, '@local' = this computer, otherwise an SSH host.
  const [hostFilter,setHostFilter]=useState('');
  const [starredOnly,setStarredOnly]=useState(false),[tagFilters,setTagFilters]=useState([]);
  const [archiveScope,setArchiveScope]=useState('active');
  const [reviewRevision,setReviewRevision]=useState(0);
  const [includeSubagents,setIncludeSubagents]=useState(false);
  const [tagDraft,setTagDraft]=useState(''),[annotationBusy,setAnnotationBusy]=useState(false);
  const [exportOpen,setExportOpen]=useState(false),[exportScope,setExportScope]=useState('filtered'),[exportFormat,setExportFormat]=useState('markdown'),[exportBusy,setExportBusy]=useState(false);
  const [exportProgress,setExportProgress]=useState({phase:'',done:0,total:0}),[exportStopping,setExportStopping]=useState(false);
  const [includeExportTools,setIncludeExportTools]=useState(false),[exportError,setExportError]=useState('');
  const [includeRawExport,setIncludeRawExport]=useState(false);
  const [exportStopped,setExportStopped]=useState(false);
  const exportDialogRef=useRef(null);
  useEffect(()=>{
    if(!exportOpen)return;
    const previous=document.activeElement;
    exportDialogRef.current?.querySelector('.export-select button:not(:disabled)')?.focus();
    return()=>{if(previous?.isConnected)previous.focus();};
  },[exportOpen]);
  const exportJobRef=useRef(null),starPendingRef=useRef(new Set());
  const [starPending,setStarPending]=useState(()=>new Set());
  const [includeStats,setIncludeStats]=useState(()=>{try{return localStorage.getItem(storageKey('export-stats'))==='true';}catch{return false;}});
  const [sortOrder,setSortOrder]=useState('recent'),[page,setPage]=useState(0);
  const [sortOpen,setSortOpen]=useState(false),[facets,setFacets]=useState({models:[],branches:[],tools:[]});
  const [allWorkspaces,setAllWorkspaces]=useState(false),[workspaceQuery,setWorkspaceQuery]=useState('');
  const [timeFilter,setTimeFilter]=useState(''),[modelFilters,setModelFilters]=useState([]),[branchFilter,setBranchFilter]=useState(''),[toolFilters,setToolFilters]=useState([]);
  const [sync,setSync]=useState({running:false}),[syncError,setSyncError]=useState('');
  const [syncStarting,setSyncStarting]=useState(false),[syncStopping,setSyncStopping]=useState(false);
  const [autoSync,setAutoSync]=useState(()=>{try{return localStorage.getItem(storageKey('auto-sync'))!=='false';}catch{return true;}});
  const [libraryReady,setLibraryReady]=useState(false),[syncStatusReady,setSyncStatusReady]=useState(false);
  const startupSyncHandled=useRef(false),syncLaunchPending=useRef(false);
  const toggleAutoSync=()=>{
    const next=!autoSync;
    try{localStorage.setItem(storageKey('auto-sync'),String(next));}catch{setNotice('Could not save the startup sync preference.');}
    setAutoSync(next);
  };
  const [mobileNav,setMobileNav]=useState(false);
  const [readingLayout]=useState(createReadingLayout);
  const layoutFlags=useSyncExternalStore(readingLayout.subscribe,readingLayout.getVisibility);
  const layoutRoot=useRef(null);
  const sidebarHidden=layoutFlags.navHidden;
  const setSidebarHidden=useCallback(value=>readingLayout.update({navHidden:typeof value==='function'?value(readingLayout.getSnapshot().navHidden):value}),[readingLayout]);
  useLayoutEffect(()=>{
    const apply=()=>applyReadingWidths(layoutRoot.current,readingLayout.getSnapshot());
    apply();return readingLayout.subscribe(apply);
  },[readingLayout]);
  const [paletteOpen,setPaletteOpen]=useState(false),[shortcutsOpen,setShortcutsOpen]=useState(false);
  const [resumeOpen,setResumeOpen]=useState(false),[resumeBusy,setResumeBusy]=useState(false),[resumeInfo,setResumeInfo]=useState(null),[resumeError,setResumeError]=useState(''),[resumeCopied,setResumeCopied]=useState(false),[resumeTerminals,setResumeTerminals]=useState([]),[resumeTerminal,setResumeTerminal]=useState('');
  const resumeDialogRef=useRef(null);
  const [loading,setLoading]=useState(true),[detailLoading,setDetailLoading]=useState(false),[notice,setNotice]=useState('');
  const [detailError,setDetailError]=useState('');
  const [entryFilter,setEntryFilter]=useState('all'); // full log: 'all' | 'user' | 'assistant' | 'tool' | 'event'
  // 'conversation' (dialogue as turns) | 'prompts' (index of prompts) | 'log' (every entry)
  const [transcriptView,setTranscriptViewState]=useState(()=>{try{return localStorage.getItem(storageKey('transcript-view'))||'conversation';}catch{return 'conversation';}});
  const setTranscriptView=v=>{setTranscriptViewState(v);try{localStorage.setItem(storageKey('transcript-view'),v);}catch{/* preference only */}};
  const [detailPage,setDetailPage]=useState(1); // A 1-based page number or 'last'.
  const transcriptRef=useRef(null),pageScroll=useRef(null);
  const [searchTarget,setSearchTarget]=useState(null);
  const searchSnapshotMatches=matchesTranscriptToken(detail?.readToken,searchTarget?.sessionToken);
  const searchEntry=searchSnapshotMatches?(searchTarget?.entryId??null):null;
  const scrolledTarget=useRef(null);
  const [collapsedEntries,setCollapsedEntries]=useState(()=>new Set());
  const [copiedEntry,setCopiedEntry]=useState(null);
  const [messageBookmarks,setMessageBookmarks]=useState(null);
  const bookmarkSessionId=detail?.session.id;
  const bookmarkReadToken=detail?.readToken;
  const bookmarkEntry=useCallback(entry=>{
    setMessageBookmarks({entry:{sessionId:bookmarkSessionId,entryId:entry.id,readToken:bookmarkReadToken??null}});
  },[bookmarkSessionId,bookmarkReadToken]);
  const [settingsOpen,setSettingsOpen]=useState(false),[settingsTab,setSettingsTab]=useState('appearance');
  const [optionalFeatures,setOptionalFeatures]=useState({continuationEnabled:false});
  const [continuationOpen,setContinuationOpen]=useState(false);
  const [continuationNote,setContinuationNote]=useState('');
  const startContinuation=(note='')=>{setContinuationNote(note);setContinuationOpen(true);};
  useEffect(()=>{
    let active=true;
    api('get_optional_features').then(value=>{if(active)setOptionalFeatures(value);}).catch(()=>{});
    return()=>{active=false;};
  },[]);
  const {preferences,update:updateAppearance,saveError:appearanceSaveError}=useAppearance();
  const [currentTime,setCurrentTime]=useState(()=>Date.now());
  const [reportRevision,setReportRevision]=useState(0);
  const [navigation,setNavigation]=useState(readNavigation);
  const navigationRef=useRef(navigation);
  const sessionRequest=useRef(0),detailRequest=useRef(0),sortAnchorRef=useRef(null);
  // Mirrors whether a sync is in flight. Background refreshes read it so
  // lock-contention failures during sync stay silent instead of wiping UI.
  const syncActiveRef=useRef(false);
  useEffect(()=>{syncActiveRef.current=sync.running||syncStarting;});
  const {view,selected}=navigation;
  // Reset per-session UI when the selection changes, during render rather than
  // in an effect (https://react.dev/learn/you-might-not-need-an-effect).
  const [shownSelection,setShownSelection]=useState(selected);
  if(shownSelection!==selected){
    setShownSelection(selected);
    setExpandedTranscript(null);
    setEntryRead(null);
    setContinuationOpen(false);
    setResumeOpen(false);setResumeInfo(null);setResumeError('');setResumeCopied(false);setResumeTerminals([]);setResumeTerminal('');
    const target=sourceJump&&String(sourceJump.sessionId)===String(selected)?sourceJump:null;
    setSearchTarget(target?{entryId:target.entryId,sessionToken:target.sessionToken}:null);setCollapsedEntries(new Set());setDetailPage(target?Math.floor(target.position/DETAIL_PAGE_SIZE)+1:1);setTagDraft('');
  }
  // Back to the first page whenever the filters change.
  const developerSearchActive=searchEngine==='developer'&&Boolean(query.trim());
  const workLink=useMemo(()=>normalizeWorkLink(query)||'',[query]);
  const developerFilters=useMemo(()=>({excludeSubagents:!includeSubagents,agent:agentFilter,project:projectFilter,models:modelFilters,tools:toolFilters,branch:branchFilter,host:hostFilter,since:timeFilter,starred:starredOnly,tags:tagFilters,archiveScope,workLink}),[includeSubagents,agentFilter,projectFilter,modelFilters,toolFilters,branchFilter,hostFilter,timeFilter,starredOnly,tagFilters,archiveScope,workLink]);
  const filterKey=JSON.stringify([includeSubagents,searchEngine,query,hostFilter,agentFilter,projectFilter,modelFilters,branchFilter,toolFilters,timeFilter,sortOrder,starredOnly,tagFilters,archiveScope]);
  const [pageFilterKey,setPageFilterKey]=useState(filterKey);
  if(pageFilterKey!==filterKey){setPageFilterKey(filterKey);setPage(0);}
  const navigate=useCallback((patch,{replace=false}={})=>{
    const next={...navigationRef.current,...patch};
    writeNavigation(next,{replace});
    navigationRef.current=next;
    setNavigation(next);
  },[]);
  const setView=nextView=>navigate({view:nextView});
  const selectSession=useCallback(sessionId=>{
    if(navigationRef.current.view==='sessions'&&String(navigationRef.current.selected)===String(sessionId))return;
    // Invalidate the previous detail request before rendering the new selection.
    detailRequest.current++;
    setSourceJump(null);
    pageScroll.current=null;
    setDetailPage(1);setDetail(null);setDetailError('');setDetailLoading(true);
    navigate({view:'sessions',selected:sessionId,selectionExplicit:true});
    setMobileNav(false);
  },[navigate,setMobileNav]);
  const updateAnalyticsNavigation=useCallback(patch=>{
    navigate({analytics:{...navigationRef.current.analytics,...patch}},{replace:true});
  },[navigate]);
  useEffect(()=>{
    writeNavigation(navigationRef.current,{replace:true});
    const handlePopState=()=>{
      const next=readNavigation();
      navigationRef.current=next;
      detailRequest.current++;
      pageScroll.current=null;
      setDetailPage(1);setDetail(null);setDetailError('');
      setNavigation(next);
      setMobileNav(false);setSortOpen(false);setSyncMenuOpen(false);
    };
    window.addEventListener('popstate',handlePopState);
    return()=>window.removeEventListener('popstate',handlePopState);
  },[]);

  const toggleCollapse=useCallback((id)=>{
    setCollapsedEntries(prev=>{
      const next=new Set(prev);
      if(next.has(id))next.delete(id);
      else next.add(id);
      return next;
    });
  },[]);

  const copyEntry=async(entry)=>{
    try{await navigator.clipboard.writeText(entryAsMarkdown(entry));setCopiedEntry(entry.id);setTimeout(()=>setCopiedEntry(current=>current===entry.id?null:current),1400);}
    catch{setNotice('Could not access the clipboard. Check browser permissions and try again.');}
  };

  const openResume=async()=>{
    if(!detail||resumeBusy)return;
    setResumeOpen(true);setResumeBusy(true);setResumeError('');setResumeInfo(null);setResumeCopied(false);
    try{
      const [terms,info]=await Promise.all([
        api('list_terminals').catch(()=>null),
        api('get_resume_info',{id:String(detail.session.id)}),
      ]);
      const list=terms?.terminals||[];
      setResumeTerminals(list);
      setResumeTerminal(terms?.saved||'default');
      setResumeInfo(info);
    }catch(e){setResumeError(e.message||'Could not prepare resume command.');}
    finally{setResumeBusy(false);}
  };
  const changeResumeTerminal=async(value)=>{
    if(!value||value===resumeTerminal)return;
    setResumeTerminal(value);
    try{await api('set_terminal_preference',{terminal:value});}
    catch(e){setNotice(e.message);}
    if(!detail)return;
    setResumeBusy(true);setResumeError('');
    try{
      const info=await api('get_resume_info',{id:String(detail.session.id),terminal:value});
      setResumeInfo(info);
    }catch(e){setResumeError(e.message||'Could not prepare resume command.');}
    finally{setResumeBusy(false);}
  };
  const launchResume=async()=>{
    if(!detail||resumeBusy)return;
    setResumeBusy(true);setResumeError('');
    try{
      const result=await api('resume_session',{id:String(detail.session.id),terminal:resumeTerminal||null});
      if(result?.ok){
        setResumeOpen(false);setResumeInfo(null);
        setNotice(`Resumed in ${result.terminal||'terminal'}.`);
      }else{
        if(result&&typeof result==='object')setResumeInfo(result);
        setResumeError(result?.message||'Could not launch the session.');
      }
    }catch(e){setResumeError(e.message||'Could not launch the session.');}
    finally{setResumeBusy(false);}
  };
  const openInEditor=async()=>{
    if(!detail)return;
    try{await api('open_in_editor',{id:String(detail.session.id)});setNotice(detail.session.host?`Opening in VS Code on ${detail.session.host}…`:'Opening in VS Code…');}
    catch(e){setNotice(e.message||'Could not open VS Code.');}
  };
  const copyResumeCommand=async()=>{
    const text=resumeInfo?.displayCommand||resumeInfo?.display_command||'';
    if(!text)return;
    try{await navigator.clipboard.writeText(text);setResumeCopied(true);setTimeout(()=>setResumeCopied(false),1400);}
    catch{setNotice('Could not access the clipboard. Check browser permissions and try again.');}
  };

  const [metadataState,setMetadataState]=useState({agents:'loading',projects:'loading',stats:'loading',facets:'loading','sync/checkpoints':'loading'});
  const metadataRequest=useRef(0);
  const metadataStatus=(key,label)=>metadataState[key]==='loading'?<span className="metadata-status" role="status"><LoaderCircle className="spin" size={12}/>{label}</span>:metadataState[key]==='error'?<span className="metadata-status" role="status">Could not load {label.toLowerCase().replace('loading ','')}<button type="button" onClick={loadMeta}>Retry</button></span>:null;
  // Database lock contention while sync holds bulk write transactions.
  // Ignored when a sync is running; successes still update the UI normally.
  const isSyncLockError=e=>/database is (locked|busy)|database table is locked/i.test(String(e?.message??e??''));
  const setChanged=(setter,data)=>setter(current=>JSON.stringify(current)===JSON.stringify(data)?current:data);
  const loadMeta=useCallback(async({silent=false}={})=>{
    const id=++metadataRequest.current;
    if(!silent)setMetadataState({agents:'loading',projects:'loading',stats:'loading',facets:'loading','sync/checkpoints':'loading'});
    const update=async(endpoint,setter)=>{
      try{const data=await api(META_COMMANDS[endpoint]);if(id===metadataRequest.current){setChanged(setter,data);setMetadataState(current=>current[endpoint]==='ready'?current:{...current,[endpoint]:'ready'});}}
      catch(e){if(id===metadataRequest.current){if(!(syncActiveRef.current&&isSyncLockError(e))){setNotice(e.message);setMetadataState(current=>({...current,[endpoint]:'error'}));}}return false;}
      return true;
    };
    const results=await Promise.all([
      update('agents',setAgents),update('projects',setProjects),update('stats',setStats),
      update('facets',setFacets),update('sync/checkpoints',setSyncCheckpoints),
    ]);
    return results.every(Boolean);
  },[]);
  const loadSessions=useCallback(async({silent=false}={})=>{
    const requestId=++sessionRequest.current;
    if(developerSearchActive){setLoading(false);setLibraryReady(true);return true;}
    if(!silent)setLoading(true);
    try{
      const sessionParams={includeSubagents,q:query,host:hostFilter,agent:agentFilter,project:projectFilter,model:modelFilters.join(','),branch:branchFilter,tool:toolFilters.join(','),since:filterSince(timeFilter),sort:sortOrder,starred:String(starredOnly),tags:tagFilters,archiveScope,limit:String(PAGE_SIZE),offset:String(page*PAGE_SIZE)};
      const result=await api('search_sessions',sessionParams);
      if(requestId!==sessionRequest.current)return;
      setChanged(setSessions,result.sessions||[]);setTotal(result.total??result.sessions?.length??0);setLibraryReady(true);
      const current=navigationRef.current;
      if(!current.selectionExplicit){
        const nextSelected=current.selected&&result.sessions?.some(s=>String(s.id)===String(current.selected))?current.selected:result.sessions?.[0]?.id??null;
        if(nextSelected!==current.selected)navigate({selected:nextSelected},{replace:true});
      }
      setSyncError('');
      const lastPage=Math.max(0,Math.ceil((result.total??0)/PAGE_SIZE)-1);
      if(page>lastPage)setPage(lastPage);
      return true;
    }catch(e){if(requestId===sessionRequest.current){if(!(syncActiveRef.current&&isSyncLockError(e))){if(!silent){setSessions([]);setTotal(0);}setSyncError(e.message);}}return false;}
    finally{if(requestId===sessionRequest.current)setLoading(false);}
  },[includeSubagents,query,developerSearchActive,hostFilter,agentFilter,projectFilter,modelFilters,branchFilter,toolFilters,timeFilter,sortOrder,starredOnly,tagFilters,archiveScope,page,navigate]);

  const reviewChanged=(id,action)=>{
    if(action==='note') return;
    if(action==='archive'&&String(navigationRef.current.selected)===String(id)){
      navigate({selectionExplicit:true},{replace:true});
    }
    setReviewRevision(value=>value+1);
  };

  useEffect(()=>{loadMeta();},[loadMeta]);
  useEffect(()=>{const timer=setInterval(()=>setCurrentTime(Date.now()),60000);return()=>clearInterval(timer);},[]);
  useEffect(()=>{
    const t=setTimeout(loadSessions,developerSearchActive?0:query?180:0);
    return()=>{
      clearTimeout(t);
      // Invalidate any outstanding list response when the search mode changes.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      sessionRequest.current++;
    };
  },[loadSessions,query,developerSearchActive,reviewRevision]);
  const detailCache=useRef(null);
  const detailForeground=useRef(null);
  const loadDetail=useCallback(async({silent=false,page=detailPage}={})=>{
    const pending=detailForeground.current;
    if(silent&&pending?.id===detailRequest.current){
      // The in-flight read may have opened its snapshot before this refresh.
      // Let it finish, then conditionally reload unless navigation superseded it.
      await pending.settled;
      if(pending.id!==detailRequest.current)return true;
    }
    const id=++detailRequest.current;
    if(!silent){
      // Release refreshes waiting for a superseded read, even if its IPC
      // response is still pending.
      pending?.settle();
      detailForeground.current=null;
    }
    if(!selected||view!=='sessions'){setDetail(null);setDetailError('');setDetailLoading(false);detailCache.current=null;return true;}
    let settle;
    if(!silent){
      const settled=new Promise(resolve=>{settle=resolve;});
      detailForeground.current={id,settled,settle};
      setDetailLoading(true);setDetailError('');
    }
    try{
      const detailParams={id:String(selected),limit:String(DETAIL_PAGE_SIZE),page:String(page)};
      const cached=detailCache.current;
      if(silent&&cached?.id===String(selected)&&cached.page===page&&cached.token)detailParams.knownToken=cached.token;
      const data=await api('get_session',detailParams);
      if(id===detailRequest.current){
        if(data.deleted){detailCache.current=null;setDetail(null);setDetailError('This session was removed. Choose another conversation.');}
        else if(!data.unchanged){detailCache.current={id:String(selected),page,token:data.readToken};setDetail(data);setDetailError('');}
      }
      return true;
    }
    catch(e){if(id===detailRequest.current&&!silent)setDetailError(e.message||'Could not load this session.');return false;}
    finally{
      if(detailForeground.current?.id===id)detailForeground.current=null;
      if(id===detailRequest.current)setDetailLoading(false);
      settle?.();
    }
  },[selected,detailPage,view]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetching shows a loading state
  useEffect(()=>{loadDetail();},[loadDetail]);
  useEffect(()=>{let cancelled=false;api('get_sync_status').then(data=>{if(!cancelled){if(!syncLaunchPending.current)setSync(data);setSyncStatusReady(true);}}).catch(()=>{});return()=>{cancelled=true;};},[]);
  const [refreshQueue]=useState(()=>createLibraryRefresh());
  useLayoutEffect(()=>{refreshQueue.setWorker(async()=>{
    const results=await Promise.all([loadMeta({silent:true}),loadSessions({silent:true}),loadDetail({silent:true})]);
    setReportRevision(value=>value+1);
    if(results.includes(false))throw new Error('Library refresh will retry.');
  });},[refreshQueue,loadMeta,loadSessions,loadDetail]);
  useEffect(()=>{refreshQueue.open();return()=>refreshQueue.close();},[refreshQueue]);
  const indexedChange=useCallback(()=>refreshQueue.request(),[refreshQueue]);
  const indexing=useIndexing({ready:libraryReady&&syncStatusReady,onChanged:indexedChange});
  useEffect(()=>{
    if(!sync.running)return;
    let active=true,busy=false;
    const timer=setInterval(async()=>{
      if(busy||document.hidden)return;busy=true;
      try{
        const s=await api('get_sync_status');if(!active)return;setChanged(setSync,s);
        if(!s.running){
          setSyncStopping(false);clearInterval(timer);refreshQueue.request().catch(()=>{});
          if(s.errors?.length){const hosts=s.errors.filter(e=>e.startsWith('host ')).map(e=>e.slice(5).split(':')[0]),files=s.errors.length-hosts.length;setNotice([hosts.length&&`Could not reach ${hosts.join(', ')}; showing sessions from the last successful fetch.`,files&&`${files} source files could not be read.`].filter(Boolean).join(' '));}
          else if(s.cancelled)setNotice('Sync paused safely. Run sync updates to continue.');
        }
      }catch{/* the next poll retries */}finally{busy=false;}
    },500);
    return()=>{active=false;clearInterval(timer);};
  },[sync.running,refreshQueue]);
  useEffect(()=>{if(!sortOpen)return;const h=e=>{if(sortAnchorRef.current&&!sortAnchorRef.current.contains(e.target))setSortOpen(false);};document.addEventListener('pointerdown',h);return()=>document.removeEventListener('pointerdown',h);},[sortOpen]);

  const refreshManagedData=async()=>{
    sessionRequest.current++;detailRequest.current++;
    setDetail(null);setDetailError('');setDetailPage(1);setPage(0);
    navigate({selected:null,selectionExplicit:false},{replace:true});
    setReportRevision(value=>value+1);
    await Promise.all([loadMeta({silent:true}),loadSessions({silent:true})]);
  };
  const refreshSyncedData=async()=>{
    // Replication only adds or updates sessions. Preserve navigation and the
    // transcript page, including when a failed transfer still imports records.
    await refreshQueue.request().catch(()=>{});
  };

  const updateAnnotations=async(patch)=>{
    if(!detail||annotationBusy)return;
    const id=detail.session.id;
    setAnnotationBusy(true);
    try{
      const updated=await api('update_session_annotations',{id,...patch});
      setDetail(current=>current?.session.id===id?{...current,session:{...current.session,...updated}}:current);
      setTagDraft('');setSearchRevision(value=>value+1);
      await Promise.all([loadSessions({silent:true}),loadMeta({silent:true})]);
    }catch(e){setNotice(e.message);}finally{setAnnotationBusy(false);}
  };
  const toggleSessionStar=async(session)=>{
    const id=session.id;
    if(starPendingRef.current.has(id))return;
    starPendingRef.current.add(id);setStarPending(new Set(starPendingRef.current));
    try{
      const updated=await api('update_session_annotations',{id,starred:!session.starred});
      setSearchRevision(value=>value+1);
      setSessions(current=>current.map(item=>item.id===id?{...item,...updated}:item));
      setDetail(current=>current?.session.id===id?{...current,session:{...current.session,...updated}}:current);
      if(starredOnly)await loadSessions({silent:true});
    }catch(e){setNotice(e.message);}finally{starPendingRef.current.delete(id);setStarPending(new Set(starPendingRef.current));}
  };
  const stopExport=async()=>{
    const job=exportJobRef.current;
    if(!job||job.cancelled||job.stopping||job.saved)return;
    job.stopping=true;setExportStopping(true);
    // During file saving, the backend decides whether cancellation arrived before commit.
    if(!job.saving)job.cancelled=true;
    job.stopPromise=(async()=>{
      try{
        if(job.registered){const stopped=await api('cancel_export',{jobId:job.id});if(stopped)job.cancelled=true;}
      }catch(e){if(!job.saved)setExportError(e.message);}
    })();
    await job.stopPromise;
  };
  const runExport=async()=>{
    if(exportJobRef.current)return;
    if(developerSearchActive&&exportScope==='filtered'){setExportError('Switch to Legacy search for filtered transcript exports, or choose the selected session or whole library.');return;}
    const exportSession=exportScope==='session'?detail?.session:null;
    if(exportScope==='session'&&(!exportSession||isDetailLoading)){setExportError('Select a session to export.');return;}
    const expectedSession=exportSession?{sourceUri:exportSession.source_uri,externalId:exportSession.external_id??null,readToken:detail.readToken}:null;
    const job={id:crypto.randomUUID(),cancelled:false};
    exportJobRef.current=job;
    setExportBusy(true);setExportStopping(false);setExportStopped(false);setExportError('');setExportProgress({phase:'Preparing export',done:0,total:0});
    let unlisten;
    try{
      const {label,extension}=transcriptFormats[exportFormat];
      await api('begin_export',{jobId:job.id});job.registered=true;
      if(job.cancelled){await api('cancel_export',{jobId:job.id});return;}
      unlisten=await listen('export-progress',({payload})=>{if(payload.jobId===job.id&&!job.cancelled)setExportProgress({phase:payload.done<payload.total?`Writing session ${payload.done+1} of ${payload.total}${payload.entries?` · ${payload.entries.toLocaleString()} entries`:''}`:'Finishing export',done:payload.done,total:payload.total});});
      if(job.cancelled)return;
      const filters={includeSubagents,q:query,host:hostFilter,agent:agentFilter,project:projectFilter,models:modelFilters,branch:branchFilter,tools:toolFilters,since:filterSince(timeFilter),sort:sortOrder,starred:starredOnly,tags:tagFilters,archiveScope};
      const preview=exportScope==='session'?null:await api('preview_transcript_export',{scope:exportScope,filters});
      if(job.cancelled)return;
      const count=preview?.count??1;
      setExportProgress({phase:'Choose where to save',done:0,total:count});
      const path=await save({defaultPath:exportFilename(exportScope,exportSession,count,exportFormat),filters:[{name:label,extensions:[extension]}]});
      if(!path||job.cancelled)return;
      setExportProgress({phase:'Writing export',done:0,total:count});
      job.saving=true;
      const result=await api('export_sessions',{
        jobId:job.id,path,format:exportFormat,scope:exportScope,id:exportSession?.id??null,
        includeStats:exportFormat!=='html'&&includeStats,includeToolBodies:exportFormat==='html'&&includeExportTools,
        expectedSession,expectedRevision:preview?.revision??null,includeRaw:exportFormat!=='html'&&includeRawExport,filters,
      });
      job.saved=true;
      await job.stopPromise;
      closeTranscriptExport();setNotice(result.warning||`Exported ${result.sessions} session${result.sessions===1?'':'s'}.`);
    }catch(e){await job.stopPromise;if(!job.cancelled)setExportError(e.message);}finally{
      await job.stopPromise;
      unlisten?.();
      try{await api('finish_export',{jobId:job.id});}catch{/* already released by the backend */}
      if(job.cancelled&&!job.saved)setExportStopped(true);
      exportJobRef.current=null;setExportBusy(false);setExportStopping(false);
    }
  };

  const closeTranscriptExport=()=>{setExportOpen(false);setIncludeExportTools(false);setIncludeRawExport(false);setExportStopped(false);setExportError('');};
  const changeExportFormat=format=>{
    setExportFormat(format);setIncludeExportTools(false);setIncludeRawExport(false);setExportStopped(false);setExportError('');
    if(format==='html')setExportScope('session');
  };

  const startSync=useCallback(async({mode='incremental',agent=''}={})=>{
    if(sync.running||syncLaunchPending.current)return;
    startupSyncHandled.current=true;syncLaunchPending.current=true;
    setSyncStarting(true);setSyncStopping(false);setSyncMenuOpen(false);setSyncError('');
    setSync({running:true,startedAt:new Date().toISOString(),filesDone:0,filesTotal:0,mode,family:agent||null});
    try{const s=await api('start_sync',{agent:agent||'',mode});setSync({...s,startedAt:new Date().toISOString(),mode,family:agent||null});}
    catch(e){setSync({running:false});setSyncError(e.message);}
    finally{syncLaunchPending.current=false;setSyncStarting(false);}
  },[sync.running,setSyncError]);

  useEffect(()=>{
    if(startupSyncHandled.current||!hasTauriRuntime()||!libraryReady||!syncStatusReady||view!=='sessions'||loading||settingsOpen)return;
    if(!autoSync){startupSyncHandled.current=true;return;}
    if(sync.running||syncStarting){startupSyncHandled.current=true;return;}
    if(selected&&!detailError&&String(detail?.session.id)!==String(selected))return;
    // Two animation frames let the loaded library/transcript paint before scanning.
    let secondFrame;
    const firstFrame=requestAnimationFrame(()=>{secondFrame=requestAnimationFrame(()=>{
      if(!startupSyncHandled.current)startSync();
    });});
    return()=>{cancelAnimationFrame(firstFrame);if(secondFrame)cancelAnimationFrame(secondFrame);};
  },[autoSync,libraryReady,syncStatusReady,view,loading,settingsOpen,sync.running,syncStarting,selected,detail,detailError,startSync]);

  const stopSync=async()=>{
    if(!sync.running||syncStarting||syncStopping||sync.phase==='stopping')return;
    setSyncStopping(true);setSyncMenuOpen(false);setSyncError('');
    try{await api('stop_sync');}
    catch(e){setSyncStopping(false);setSyncError(e.message);}
  };

  const groups=useMemo(()=>{
    const out=[];let key='';for(const s of sessions){const k=(parseDate(s.last_event_at||s.started_at)?.toDateString()||'Date unavailable');if(k!==key){key=k;out.push({label:relativeDate(s.last_event_at||s.started_at),items:[]});}out.at(-1).items.push(s);}return out;
  },[sessions]);
  const entryCounts=useMemo(()=>{
    const entries=detail?.entries||[];
    let user=0,assistant=0,tool=0,event=0;
    for(const e of entries){
      if(hasToolActivity(e))tool++;
      if(isTypedPrompt(e))user++;
      else if(e.role==='assistant')assistant++;
      if(isSessionEvent(e))event++;
    }
    return{all:entries.length,user,assistant,tool,event};
  },[detail]);
  const detailEntries=useMemo(()=>{
    const entries=detail?.entries||[];
    // Tool results are already shown inside their call's card; hide the
    // standalone result entry when its call (with output) is on this page.
    const shownResults=new Set(entries.flatMap(e=>(e.tools||[]).filter(t=>t.call_id&&t.result_text).map(t=>t.call_id)));
    const resultId=p=>{try{const d=JSON.parse(p.data_json||'{}');return d.tool_use_id||d.call_id;}catch{return null;}};
    const duplicateResult=e=>e.parts?.length>0&&e.parts.every(p=>p.kind==='tool_result'&&shownResults.has(resultId(p)));
    return entries.filter(e=>{
      if(e.id===searchEntry||e.deferred)return true;
      if(duplicateResult(e))return false;
      if(entryFilter==='user')return isTypedPrompt(e);
      if(entryFilter==='assistant')return e.role==='assistant';
      if(entryFilter==='tool')return hasToolActivity(e);
      if(entryFilter==='event')return isSessionEvent(e);
      return true;
    });
  },[detail,entryFilter,searchEntry]);
  useLayoutEffect(()=>{
    if(detailLoading||!searchTarget||scrolledTarget.current===searchTarget)return;
    if(!searchSnapshotMatches){
      scrolledTarget.current=searchTarget;
      requestAnimationFrame(()=>setNotice('The transcript changed. Refresh the results before opening this message.'));
      return;
    }
    const target=document.getElementById(`entry-${searchTarget.entryId}`);
    if(target){
      scrolledTarget.current=searchTarget;
      target.scrollIntoView({block:'center'});
    }
  },[detail,detailLoading,searchTarget,searchSnapshotMatches,transcriptView]);
  const openSearchEntry=entry=>{
    if(entry.sessionToken===null){setNotice('Refresh the results before opening this message.');return;}
    pageScroll.current=null;
    setEntryFilter('all');setTranscriptView('log');setSearchTarget({entryId:entry.id,sessionToken:entry.sessionToken});
    setCollapsedEntries(previous=>{const next=new Set(previous);next.delete(entry.id);return next;});
    setDetailPage(Math.floor(entry.position/DETAIL_PAGE_SIZE)+1);
  };
  // Shared with search and project/file sources: positions are row offsets, not ordinals.
  const openSessionSource=(sessionId,source)=>{
    selectSession(sessionId);
    if(source?.sessionToken===null&&source.entryId!=null){setNotice('Refresh the results before opening this message.');return;}
    if(!source||!Number.isInteger(source.entryId)||!Number.isInteger(source.position)||source.position<0)return;
    pageScroll.current=null;
    setSourceJump({sessionId,entryId:source.entryId,position:source.position,sessionToken:source.sessionToken});
    setEntryFilter('all');setTranscriptView('log');setSearchTarget({entryId:source.entryId,sessionToken:source.sessionToken});
    setCollapsedEntries(previous=>{const next=new Set(previous);next.delete(source.entryId);return next;});
    const page=Math.floor(source.position/DETAIL_PAGE_SIZE)+1;
    setDetailPage(page);
    if(String(selected)===String(sessionId)&&view==='sessions'){
      if(page!==detailPage){detailRequest.current++;setDetailLoading(true);setDetailError('');}
      else if(!matchesTranscriptToken(detail?.readToken,source.sessionToken))loadDetail();
    }
  };
  const openDeveloperResult=result=>openSessionSource(result.sessionId,{entryId:result.entryId,position:result.position,sessionToken:result.sessionToken});
  const turns=useMemo(()=>buildConversation(detail?.entries),[detail?.entries]);
  const openTurn=id=>{setTranscriptView('conversation');requestAnimationFrame(()=>document.getElementById(`turn-${id}`)?.scrollIntoView({block:'start'}));};
  // Transcript pagination derived from the backend's total/limit/offset.
  const detailTotal=detail?.total??detail?.entries?.length??0;
  const detailLimit=detail?.limit||DETAIL_PAGE_SIZE;
  const detailTotalPages=Math.max(1,Math.ceil(detailTotal/detailLimit));
  const detailSafePage=Math.min(detailTotalPages,Math.floor((detail?.offset??0)/detailLimit)+1);
  const hasSelectedDetail=Boolean(detail)&&String(detail.session.id)===String(selected);
  const isDetailLoading=detailLoading||(!hasSelectedDetail&&!detailError&&(Boolean(selected)||loading));
  const loadDeferredEntry=async entry=>{
    if(entryReadPending.current||!detail?.readToken)return;
    entryReadPending.current=true;
    const token=detail.readToken;
    setEntryRead({id:entry.id,token,busy:true});
    try{
      const full=await api('read_transcript_entry',{sessionId:detail.session.id,entryId:entry.id,readToken:token});
      setExpandedTranscript({token,entry:full});
      setEntryRead(null);
    }catch(error){setEntryRead({id:entry.id,token,error:error.message});}
    finally{entryReadPending.current=false;}
  };
  const gotoDetailPage=page=>{
    setExpandedTranscript(null);
    setEntryRead(null);
    setSearchTarget(null);setSourceJump(null);
    if(page===detailPage){
      if(detailError)loadDetail();
      else if(transcriptRef.current)transcriptRef.current.scrollTop=page==='last'?transcriptRef.current.scrollHeight:0;
      return;
    }
    detailRequest.current++;
    pageScroll.current={sessionId:String(selected),page};
    setDetailLoading(true);
    setDetailError('');
    setDetailPage(page);
  };
  useLayoutEffect(()=>{
    const pending=pageScroll.current;
    if(!pending||!hasSelectedDetail||isDetailLoading||detailError||!transcriptRef.current)return;
    pageScroll.current=null;
    if(pending.sessionId===String(selected)&&pending.page===detailPage){
      const transcript=transcriptRef.current;
      transcript.scrollTop=detailPage==='last'?transcript.scrollHeight:0;
    }
  },[hasSelectedDetail,isDetailLoading,detailError,detailPage,selected]);
  const matchingProjects=projects.filter(p=>`${p.display_name||''} ${p.path||''}`.toLowerCase().includes(workspaceQuery.trim().toLowerCase()));
  const shownProjects=matchingProjects.slice(0,workspaceQuery||allWorkspaces?matchingProjects.length:9);
  const latestSync=syncCheckpoints.reduce((latest,item)=>{
    if(!item?.completed_at) return latest;
    if(!latest) return item.completed_at;
    const itemMs = parseDate(item.completed_at)?.getTime() || 0;
    const latestMs = parseDate(latest)?.getTime() || 0;
    return itemMs > latestMs ? item.completed_at : latest;
  },null);
  const checkpointFor=family=>syncCheckpoints.find(item=>item.family===family)?.completed_at;

  const syncLabel=syncStarting?'Starting…':syncStopping||sync.phase==='stopping'?'Stopping…':sync.running?(sync.phase==='mirroring'?'Refreshing SSH histories…':`Syncing ${sync.filesDone||0}/${sync.filesTotal||0}`):'Sync';
  const lastSyncText=metadataState['sync/checkpoints']==='loading'?'Loading…':metadataState['sync/checkpoints']==='error'?'Unavailable':latestSync?relativeAgo(latestSync,currentTime):'Never';
  const filterDefaults=!(includeSubagents||timeFilter||modelFilters.length||branchFilter||toolFilters.length||starredOnly||tagFilters.length||hostFilter||agentFilter||projectFilter||archiveScope!=='active');
  const clearAllFilters=()=>{setIncludeSubagents(false);setTimeFilter('');setModelFilters([]);setBranchFilter('');setToolFilters([]);setStarredOnly(false);setTagFilters([]);setHostFilter('');setAgentFilter('');setProjectFilter('');setArchiveScope('active');};
  const showSearchResults=()=>navigate({view:'sessions',selected:null,selectionExplicit:true});
  const revealNarrowSessionList=()=>{
    if(window.matchMedia?.('(max-width: 760px)')?.matches)showSearchResults();
  };
  const updateQuery=value=>{
    if(!value.trim()&&!navigationRef.current.selected)navigate({selectionExplicit:false},{replace:true});
    setQuery(value);
  };
  const findWorkLink=url=>{
    clearAllFilters();
    setArchiveScope('all');
    setQuery(url);
    readingLayout.update({focusMode:false,listHidden:false,filtersHidden:false});
    showSearchResults();
    focusAfterRender('[aria-label="Search sessions"]');
  };
  const showSessions=()=>navigate({view:'sessions',selectionExplicit:false});
  const changeSearchEngine=engine=>{
    setSearchEngine(engine);
    try { localStorage.setItem(storageKey('search-engine'),engine); } catch { /* preference only */ }
  };
  const currentSearch=()=>savedSearchFilters({query,engine:searchEngine,mode:developerResultMode,host:hostFilter,
    agent:agentFilter,project:projectFilter,since:timeFilter,branch:branchFilter,models:modelFilters,tools:toolFilters,
    tags:tagFilters,starred:starredOnly,includeSubagents,archiveScope,sort:sortOrder});
  const updateSavedSearches=values=>{
    try { writeSavedSearches(values);setSavedSearches(values);return true; }
    catch { return false; }
  };
  const runSavedSearch=({filters})=>{
    setPaletteOpen(false);
    setSavedSearchesOpen(false);
    if(filters.engine==='developer'&&filters.query.trim())showSearchResults();
    else showSessions();
    readingLayout.update({focusMode:false,listHidden:false,filtersHidden:false});
    changeSearchEngine(filters.engine);
    setDeveloperResultMode(filters.mode);
    setQuery(filters.query);
    setHostFilter(filters.host);
    setAgentFilter(filters.agent);
    setProjectFilter(filters.project);
    setTimeFilter(filters.since);
    setBranchFilter(filters.branch);
    setModelFilters(filters.models);
    setToolFilters(filters.tools);
    setTagFilters(filters.tags);
    setStarredOnly(filters.starred);
    setIncludeSubagents(filters.includeSubagents);
    setArchiveScope(filters.archiveScope);
    setSortOrder(filters.sort);
    setPage(0);
    setSavedSearchRun(value=>value+1);
  };
  const openPreviewedSession=id=>{
    setQuickLookId(null);
    setBranchSessionsId(null);
    selectSession(id);
    requestAnimationFrame(()=>document.querySelector('.detail-column')?.focus());
  };
  const hostName=h=>h==='@local'?'This computer':h;
  const activeChips=[
    archiveScope!=='active'&&{key:'archive',label:ARCHIVE_LABELS[archiveScope],clear:()=>setArchiveScope('active')},
    hostFilter&&{key:'host',icon:hostFilter==='@local'?<Laptop size={12}/>:<Server size={12}/>,label:hostName(hostFilter),clear:()=>setHostFilter('')},
    agentFilter&&{key:'agent',icon:<span className={`agent-dot ${agentColors[agentFilter]||'gray'}`}/>,label:familyLabel(agentFilter),clear:()=>setAgentFilter('')},
    projectFilter&&{key:'project',icon:<Folder size={12}/>,label:shortPath(projectFilter),title:projectFilter,clear:()=>setProjectFilter('')},
    ...tagFilters.map(tag=>({key:`tag-${tag}`,icon:<Tag size={12}/>,label:tag,clear:()=>setTagFilters(tags=>tags.filter(t=>t!==tag))})),
  ].filter(Boolean);
  const navCount=n=><span className="nav-count">{Number(n||0).toLocaleString()}</span>;

  const sessionUnavailable=()=>view!=='sessions'||!hasSelectedDetail||isDetailLoading?'Open a loaded session first.':null;
  const keyboardContext=useMemo(()=>({mac:isMacPlatform(),view}),[view]);
  // Feature views add definitions here: the palette, shortcut dispatch and help
  // consume this same registry. Disabled predicates return a visible reason.
  /* eslint-disable react-hooks/refs -- registry builders store navigation callbacks; they never invoke them during render. */
  const commandRegistry=createCommandRegistry([
    {id:'palette.open',title:'Open command palette',shortcuts:['Mod+k'],allowInInput:true,run:()=>setPaletteOpen(true)},
    {id:'search.global',title:'Search all sessions',shortcuts:['/'],run:()=>{readingLayout.update({focusMode:false,filtersHidden:false});setView('sessions');focusAfterRender('[aria-label="Search sessions"]');}},
    {id:'search.saved',title:'Manage saved searches',run:()=>setSavedSearchesOpen(true)},
    {id:'search.session',title:'Search this session',shortcuts:['Mod+f'],allowInInput:true,disabled:sessionUnavailable,run:()=>{readingLayout.update({searchVisible:true});focusAfterRender('[aria-label="Search this session"]');}},
    {id:'message-bookmarks.open',title:'Open message bookmarks',run:()=>setMessageBookmarks({})},
    {id:'sidebar.toggle',title:'Toggle sidebar',shortcuts:['Mod+b'],run:()=>{
      if(layoutFlags.focusMode){readingLayout.update({focusMode:false,navHidden:false});setMobileNav(window.matchMedia('(max-width: 1100px)').matches);focusAfterRender('.nav-primary button');return;}
      if(window.matchMedia('(max-width: 1100px)').matches){setSidebarHidden(false);setMobileNav(value=>!value);}
      else{setSidebarHidden(value=>!value);setMobileNav(false);focusAfterRender(sidebarHidden?'.nav-primary button':'.main-panel');}
    }},
    {id:'shortcuts.help',title:'Keyboard shortcuts',shortcuts:['?'],run:()=>setShortcutsOpen(true)},
    {id:'ui.dismiss',title:'Dismiss menu or navigation',scope:'Open menus/navigation',shortcuts:['Escape'],hidden:true,
      when:()=>sortOpen||syncMenuOpen||mobileNav||layoutFlags.searchVisible,run:()=>{setSortOpen(false);setSyncMenuOpen(false);setMobileNav(false);readingLayout.update({searchVisible:false});}},
    {id:'reading.focus',title:layoutFlags.focusMode?'Exit focus mode':'Enter focus mode',shortcuts:['Mod+Shift+f'],allowInInput:true,disabled:sessionUnavailable,run:()=>{readingLayout.update({focusMode:!layoutFlags.focusMode,searchVisible:false});focusAfterRender('.transcript-scroll');}},
    {id:'reading.exit',title:'Exit focus mode',shortcuts:['Escape'],hidden:true,allowInInput:true,when:()=>layoutFlags.focusMode,run:()=>{readingLayout.update({focusMode:false});focusAfterRender('.transcript-scroll');}},
    {id:'reading.list',title:layoutFlags.listHidden?'Show session list':'Hide session list',run:()=>readingLayout.update({listHidden:!layoutFlags.listHidden,focusMode:false})},
    ...createNavigationCommands([
      {id:'view.sessions',title:'Show sessions',open:showSessions},
      {id:'view.analytics',title:'Show analytics',open:()=>setView('analytics')},
    ]),
    ...createLiveCommands({openLive:()=>{setView('live');focusAfterRender('.live-title-row h1','.main-panel');},openFiles:onOpenFiles||(()=>{setView('projects');focusAfterRender('.main-panel');}),observer:indexingObserver??indexing}),
    {id:'settings.open',title:'Open settings',shortcuts:['Mod+,'],run:()=>setSettingsOpen(true)},
    {id:'focus.sidebar',title:'Focus sidebar',run:()=>{readingLayout.update({focusMode:false});setSidebarHidden(false);setMobileNav(true);focusAfterRender('.nav-primary button');}},
    {id:'focus.sessions',title:'Focus session list',shortcuts:['Mod+Shift+l'],allowInInput:true,run:()=>{readingLayout.update({focusMode:false,listHidden:false});setView('sessions');focusAfterRender('[data-session-list] [aria-current="true"]','[data-session-list] [data-session-navigation]','.session-list .session-card','.session-list');}},
    {id:'focus.transcript',title:'Focus transcript',shortcuts:['Mod+Shift+t'],allowInInput:true,disabled:sessionUnavailable,run:()=>focusAfterRender('.transcript-scroll')},
    ...[['j','Next session',1],['k','Previous session',-1],['ArrowDown','Next session',1],['ArrowUp','Previous session',-1],['Home','First session','first'],['End','Last session','last']].map(([key,title,direction])=>({
      id:`list.move.${key}`,title,scope:'Session list',shortcuts:[key],hidden:true,when:context=>!!context.sessionList,
      run:context=>moveRegionFocus(context.sessionList,SESSION_ITEM_SELECTOR,direction),
    })),
    {id:'list.open',title:'Open focused session',scope:'Session list',shortcuts:['Enter'],hidden:true,when:context=>context.onSessionCard,run:context=>context.target.click()},
    {id:'list.quick-look',title:'Quick Look at focused session',scope:'Session list',shortcuts:[' '],hidden:true,
      when:context=>view==='sessions'&&context.onSessionCard&&Boolean(context.target.dataset.sessionId)&&context.target.getAttribute('aria-disabled')!=='true',
      run:context=>setQuickLookId(context.target.dataset.sessionId)},
    {id:'transcript.first',title:'First transcript page',disabled:()=>sessionUnavailable()||(detailSafePage<=1?'Already on the first page.':null),run:()=>gotoDetailPage(1)},
    {id:'transcript.previous',title:'Previous transcript page',disabled:()=>sessionUnavailable()||(detailSafePage<=1?'Already on the first page.':null),run:()=>gotoDetailPage(detailSafePage-1)},
    {id:'transcript.next',title:'Next transcript page',disabled:()=>sessionUnavailable()||(detailSafePage>=detailTotalPages?'Already on the last page.':null),run:()=>gotoDetailPage(detailSafePage+1)},
    {id:'transcript.last',title:'Last transcript page',disabled:()=>sessionUnavailable()||(detailTotalPages===1?'This transcript has one page.':null),run:()=>gotoDetailPage('last')},
    {id:'session.star',title:detail?.session.starred?'Unstar selected session':'Star selected session',disabled:()=>sessionUnavailable()||(starPending.has(detail?.session.id)?'Saving bookmark…':null),run:()=>toggleSessionStar(detail.session)},
    {id:'export.open',title:'Export sessions',disabled:()=>exportBusy?'An export is already running.':null,run:()=>setExportOpen(true)},
    {id:'session.resume',title:'Resume selected session',disabled:sessionUnavailable,run:openResume},
    {id:'session.editor',title:'Open workspace in VS Code',disabled:sessionUnavailable,run:openInEditor},
    {id:'session.continue',title:'Continue in another harness',disabled:()=>sessionUnavailable()||(!optionalFeatures.continuationEnabled?'Enable continuation in Settings first.':null),run:()=>startContinuation()},
    {id:'history.refresh',title:'Refresh histories',disabled:()=>sync.running||syncStarting?'History refresh is already running.':null,run:()=>startSync()},
  ]);
  /* eslint-enable react-hooks/refs */
  useEffect(()=>{
    const onKeyDown=event=>{
      const modalOpen=paletteOpen||shortcutsOpen||settingsOpen||exportOpen||resumeOpen||continuationOpen||Boolean(messageBookmarks);
      commandRegistry.handleKeyDown(event,keyboardEventContext(event,{...keyboardContext,modalOpen}));
    };
    window.addEventListener('keydown',onKeyDown);
    return()=>window.removeEventListener('keydown',onKeyDown);
  },[commandRegistry,keyboardContext,paletteOpen,shortcutsOpen,settingsOpen,exportOpen,resumeOpen,continuationOpen,messageBookmarks,sortOpen,syncMenuOpen,mobileNav]);
  const runPaletteAction=action=>{setPaletteOpen(false);requestAnimationFrame(action);};
  const navigateSidebar=event=>{
    if(!event.target.matches('.nav-item')||event.altKey||event.metaKey||event.ctrlKey||event.isComposing)return;
    const direction={ArrowDown:1,ArrowUp:-1,Home:'first',End:'last'}[event.key];
    if(direction!==undefined){event.preventDefault();moveRegionFocus(event.currentTarget,'.nav-item',direction);}
  };

  const readerActive=view==='sessions'&&Boolean(selected);
  return <div ref={layoutRoot} className={`app-shell ${sidebarHidden?'sidebar-hidden':''} ${readerActive?'has-selected-session':''} ${readerActive&&layoutFlags.focusMode?'reader-focus':''} ${readerActive&&layoutFlags.listHidden?'reader-list-hidden':''} ${readerActive&&layoutFlags.filtersHidden?'reader-filters-hidden':''} ${readerActive&&layoutFlags.headerHidden?'reader-header-hidden':''} ${readerActive&&layoutFlags.toolsHidden?'reader-tools-hidden':''} ${layoutFlags.searchVisible?'reader-search-open':''} ${detailTotalPages<=1?'reader-single-page':''}`}>

    {paletteOpen&&<CommandPalette registry={commandRegistry} context={keyboardContext} projects={projects} savedSearches={savedSearches}
      onClose={()=>setPaletteOpen(false)} onExecute={id=>runPaletteAction(()=>commandRegistry.execute(id,keyboardContext))}
      onSavedSearch={runSavedSearch}
      onSession={id=>runPaletteAction(()=>{selectSession(id);focusAfterRender('.detail-column');})}
      onProject={project=>runPaletteAction(()=>{showSessions();setProjectFilter(project.path);focusAfterRender('[aria-label="Search sessions"]');})}/>}
    {savedSearchesOpen&&<SavedSearches searches={savedSearches} current={currentSearch()} onChange={updateSavedSearches} onRun={runSavedSearch} onClose={()=>setSavedSearchesOpen(false)}/>}
    {quickLookId!=null&&<QuickLook key={quickLookId} sessionId={quickLookId} onOpen={openPreviewedSession} onClose={()=>setQuickLookId(null)}/>}
    {branchSessionsId!=null&&<BranchSessions key={branchSessionsId} sessionId={branchSessionsId} includeSubagents={includeSubagents} onOpen={openPreviewedSession} onClose={()=>setBranchSessionsId(null)}/>}
    {shortcutsOpen&&<ShortcutHelp registry={commandRegistry} context={keyboardContext} onClose={()=>setShortcutsOpen(false)}/>}
    {messageBookmarks&&<MessageBookmarks entry={messageBookmarks.entry} onClose={()=>setMessageBookmarks(null)}
      onSaved={setNotice} onOpen={target=>{setMessageBookmarks(null);openSessionSource(target.sessionId,target);focusAfterRender('.transcript-scroll');}}/>}
    <Suspense fallback={<div className="export-backdrop" role="status"><span className="data-status"><LoaderCircle className="spin" size={16}/>Opening settings…</span></div>}>
      {settingsOpen&&<SettingsDialog initialTab={settingsTab} onClose={()=>setSettingsOpen(false)} onSectionChange={setSettingsTab}
        preferences={preferences} onAppearanceChange={updateAppearance} appearanceSaveError={appearanceSaveError}
        autoSync={autoSync} onAutoSyncChange={toggleAutoSync} onRefreshHistories={()=>startSync()} syncRunning={sync.running||syncStarting} indexing={indexing}
        onFeaturesChanged={setOptionalFeatures} onLibraryChanged={refreshSyncedData} onManagedDataChanged={refreshManagedData}
        onRemotesChanged={()=>loadMeta({silent:true})}/>}
      {continuationOpen&&detail&&<ContinuationDialog sessionId={String(detail.session.id)} initialNote={continuationNote} onClose={()=>setContinuationOpen(false)}/>}
    </Suspense>
    {mobileNav&&<div className="sidebar-scrim" onClick={()=>setMobileNav(false)}/>}
    <aside className={`sidebar ${mobileNav?'sidebar-open':''}`} aria-label="Navigation" onKeyDown={navigateSidebar}
      onFocusCapture={()=>{if(window.matchMedia('(max-width: 1100px)').matches)setMobileNav(true);}}>
      <div className="brand-row">
        <span className="brand-mark"><BrandMark size={18}/></span>
        <span className="brand-name">{BRAND.wordmark[0]}<span className="brand-muted">{BRAND.wordmark[1]}</span></span>
        <button type="button" className="icon-button sidebar-collapse" aria-label="Hide navigation" onClick={()=>setSidebarHidden(true)}><PanelLeftClose size={16}/></button>
        <button className="icon-button sidebar-mobile-close" onClick={()=>setMobileNav(false)} aria-label="Close navigation"><X size={16}/></button>
      </div>
      <nav className="nav-primary" aria-label="Views">
        <button className={`nav-item ${view==='sessions'?'nav-active':''}`} aria-current={view==='sessions'?'page':undefined} onClick={showSessions}><MessageSquareText size={16}/><span>Sessions</span>{metadataState.stats==='ready'&&navCount(stats.sessions)}</button>
        <button className={`nav-item ${view==='live'?'nav-active':''}`} aria-current={view==='live'?'page':undefined} onClick={()=>setView('live')}><RefreshCw size={16}/><span>Live</span></button>
        <button className={`nav-item ${view==='analytics'?'nav-active':''}`} aria-current={view==='analytics'?'page':undefined} onClick={()=>setView('analytics')}><TrendingUp size={16}/><span>Analytics</span></button>
        <button type="button" className="nav-item" onClick={()=>setMessageBookmarks({})}><Bookmark size={16}/><span>Message bookmarks</span></button>
        <button className={`nav-item ${view==='projects'?'nav-active':''}`} aria-current={view==='projects'?'page':undefined} onClick={()=>{setView('projects');setMobileNav(false);}}><FileCode2 size={16}/><span>Files and Git</span></button>
      </nav>
      <div className="sidebar-scroll">
        <section className="nav-section">
          <div className="section-heading"><span className="section-label">Hosts</span><button className="tiny-icon" title="Manage remote hosts" aria-label="Manage remote hosts" onClick={()=>{setSettingsTab('remotes');setSettingsOpen(true);}}><Plus size={14}/></button></div>
          <button className={`nav-item ${hostFilter==='@local'?'nav-active':''}`} aria-pressed={hostFilter==='@local'} onClick={()=>{showSessions();setHostFilter(hostFilter==='@local'?'':'@local');}}><Laptop size={15}/><span>This computer</span></button>
          {(facets.hosts||[]).map(h=><button key={h.value} title={`Sessions from ${h.value}`} aria-pressed={hostFilter===h.value} className={`nav-item ${hostFilter===h.value?'nav-active':''}`} onClick={()=>{showSessions();setHostFilter(hostFilter===h.value?'':h.value);}}><Server size={15}/><span className="ellipsis">{h.value}</span>{navCount(h.sessions)}</button>)}
          {!(facets.hosts||[]).length&&<button className="nav-item nav-hint" onClick={()=>{setSettingsTab('remotes');setSettingsOpen(true);}}><Plus size={15}/><span>Add an SSH host</span></button>}
        </section>
        <section className="nav-section">
          <div className="section-heading"><span className="section-label">Agents</span></div>
          {agents.map(a=><button key={a.family} aria-pressed={agentFilter===a.family} className={`nav-item ${agentFilter===a.family?'nav-active':''}`} onClick={()=>{showSessions();setAgentFilter(agentFilter===a.family?'':a.family);}}><span className={`agent-dot ${agentColors[a.family]||'gray'}`}/><span className="ellipsis">{a.product}</span>{navCount(a.sessions)}</button>)}
          {metadataStatus('agents','Loading agents…')}
          {metadataState.agents==='ready'&&!agents.length&&<div className="nav-empty">Refresh to discover agents</div>}
        </section>
        <section className="nav-section">
          <div className="section-heading"><span className="section-label">Workspaces</span>{matchingProjects.length>9&&!workspaceQuery&&<button className="section-link" onClick={()=>setAllWorkspaces(!allWorkspaces)}>{allWorkspaces?'Fewer':`All ${matchingProjects.length}`}</button>}</div>
          {projects.length>6&&<label className="workspace-search"><Search size={13}/><input value={workspaceQuery} onChange={e=>setWorkspaceQuery(e.target.value)} placeholder="Find a workspace" aria-label="Search workspaces"/>{workspaceQuery&&<button type="button" aria-label="Clear workspace search" onClick={()=>setWorkspaceQuery('')}><X size={12}/></button>}</label>}
          {shownProjects.map(p=><button key={p.path} title={p.path} aria-pressed={projectFilter===p.path} className={`nav-item ${projectFilter===p.path?'nav-active':''}`} onClick={()=>{showSessions();setProjectFilter(projectFilter===p.path?'':p.path);}}><Folder size={15}/><span className="ellipsis">{p.display_name||shortPath(p.path)}</span>{p.path.includes(':/')&&<span className="nav-host">{p.path.split(':')[0]}</span>}{navCount(p.sessions)}</button>)}
          {metadataStatus('projects','Loading workspaces…')}
          {metadataState.projects==='ready'&&!shownProjects.length&&<div className="nav-empty">{workspaceQuery?'No matching workspaces':'No workspaces yet'}</div>}
        </section>
      </div>
      <div className="sidebar-foot">
        <button type="button" className="nav-item" onClick={()=>setPaletteOpen(true)} aria-label="Open command palette"><Search size={15}/><span>Commands</span><kbd>{shortcutLabel('Mod+k',keyboardContext.mac)}</kbd></button>
        <button type="button" className="nav-item" onClick={()=>setShortcutsOpen(true)}><CircleHelp size={15}/><span>Keyboard shortcuts</span><kbd>?</kbd></button>
        <div className="sync-card">
          <IndexingControl observer={indexing}/>
          <div className="sync-card-text"><span className={`sync-dot ${sync.running?'running':''}`}/><span>{sync.running?(sync.phase==='mirroring'?'Refreshing SSH histories…':sync.filesTotal?`Refreshing ${sync.filesDone||0} of ${sync.filesTotal}`:'Checking sources…'):`Refreshed ${lastSyncText}`}</span></div>
          <div className="sync-action">
            <button type="button" className={`sync-button ${sync.running?'sync-stop':''}`} onClick={sync.running?stopSync:()=>startSync()} disabled={syncStarting||syncStopping||(sync.running&&sync.phase==='stopping')} title={sync.running?'Stop history refresh':'Refresh histories from local files and SSH hosts'} aria-label={sync.running?'Stop history refresh':'Refresh histories'}>{sync.running?<Square size={13}/>:<RefreshCw size={14}/>}<span>{sync.running?'Stop refresh':syncLabel==='Sync'?'Refresh histories':syncLabel}</span></button>
            <button type="button" className="sync-options-button" onClick={()=>setSyncMenuOpen(!syncMenuOpen)} aria-label="History refresh options" title="History refresh options" aria-haspopup="dialog" aria-expanded={syncMenuOpen}><ChevronDown size={14}/></button>
            {syncMenuOpen&&<SyncMenu
              agents={agents} disabled={sync.running||syncStarting}
              startSync={startSync} onClose={()=>setSyncMenuOpen(false)}
              agentStatus={metadataStatus('agents','Loading agents…')}
              checkpointStatus={metadataStatus('sync/checkpoints','Loading sync history…')}
              agentDescription={family=>metadataState['sync/checkpoints']==='loading'?'Loading sync history…':metadataState['sync/checkpoints']==='error'?'Sync history unavailable':checkpointFor(family)?`Since ${formatSyncTime(checkpointFor(family),currentTime)}`:'First sync · scans all history'}
            />}
          </div>
          {sync.running&&<div className="sync-progress"><span style={{width:`${sync.filesTotal?Math.min(100,sync.filesDone/sync.filesTotal*100):4}%`}}/></div>}
        </div>
        <SettingsButton onClick={section=>{if(section)setSettingsTab(section);setSyncMenuOpen(false);setSettingsOpen(true);}}/>
      </div>
    </aside>
    <PanelResize layout={readingLayout} setting="navWidth" label="Navigation width" className="nav-resize"/>

    <main className="main-panel" tabIndex={-1}>
      {sidebarHidden&&<button type="button" className="sidebar-reopen text-button" onClick={()=>{setSidebarHidden(false);setMobileNav(true);}} aria-label="Show navigation"><Menu size={16}/>Show navigation</button>}
      {view === 'live' ? <Suspense fallback={<div className="detail-loading" role="status">Opening live activity…</div>}><LiveView focusOnMount agents={agents} projects={projects} observer={indexingObserver??indexing}
        onSelectSession={openSessionSource} onOpenNav={()=>{setSidebarHidden(false);setMobileNav(true);}}/></Suspense> : view === 'projects' ? (
        <Suspense fallback={<div className="detail-loading" role="status">Opening file evidence…</div>}><ProjectsView onSelectSession={openSessionSource} onOpenNav={()=>{setSidebarHidden(false);setMobileNav(true);}} refreshKey={reportRevision}/></Suspense>
      ) : view === 'analytics' ? (
        <Suspense fallback={<div className="detail-loading" role="status"><LoaderCircle className="spin" size={18}/>Opening analytics…</div>}><AnalyticsView
          agents={agents}
          projects={projects}
          metadataState={metadataState}
          refreshKey={reportRevision}
          syncRunning={sync.running}
          navigationState={navigation.analytics}
          onNavigationChange={updateAnalyticsNavigation}
          onSelectSession={selectSession}
          onOpenNav={() => setMobileNav(true)}
        /></Suspense>
      ) : (
        <div className="content-area">
          <header className="toolbar">
            <button className="icon-button mobile-menu" onClick={()=>{setSidebarHidden(false);setMobileNav(true);}} aria-label="Open navigation"><Menu size={18}/></button>
            <div className="search-wrap"><Search size={15}/><input value={query} onChange={e=>updateQuery(e.target.value)} placeholder={searchEngine==='developer'?'Words, "phrases", agent:codex, file:src/…':'Search titles, prompts, and transcripts'} aria-label="Search sessions" maxLength={4096} aria-describedby={developerSearchActive?'developer-search-help':undefined}/>{query&&<button className="clear-search" onClick={()=>updateQuery('')} aria-label="Clear search"><X size={14}/></button>}</div>
            <button type="button" className="filter-button saved-searches-button" onClick={()=>setSavedSearchesOpen(true)}><ListFilterPlus size={14}/><span>Saved searches</span></button>
            <div className="search-engine-switch" role="group" aria-label="Search engine">{[['developer','Developer search'],['legacy','Legacy search']].map(([value,label])=><button type="button" key={value} aria-pressed={searchEngine===value} onClick={()=>changeSearchEngine(value)}>{label}</button>)}</div>
            <div className="toolbar-actions">
              <button type="button" className={`filter-button ${starredOnly?'filter-has-value':''}`} onClick={()=>setStarredOnly(v=>!v)} aria-pressed={starredOnly} title="Show starred sessions"><Star size={14} fill={starredOnly?'currentColor':'none'}/><span>Starred</span></button>
              <button type="button" className={`filter-button ${includeSubagents?'filter-has-value':''}`} onClick={()=>setIncludeSubagents(v=>!v)} aria-pressed={includeSubagents} title="Show background and subagent sessions"><Bot size={14}/><span>Show subagents</span></button>
              <OptionFilter label="Session visibility" plural="Session visibility" icon={Archive} ariaLabel="Session visibility"
                options={ARCHIVE_OPTIONS} anyLabel={ARCHIVE_LABELS.active} value={archiveScope==='active'?'':archiveScope}
                onChange={value=>{setArchiveScope(value||'active');revealNarrowSessionList();}}/>
              <DateFilter value={timeFilter} onChange={setTimeFilter}/>
              <ModelFilter loading={metadataState.facets==='loading'} error={metadataState.facets==='error'} onRetry={loadMeta} models={facets.models} selected={modelFilters} onChange={setModelFilters}/>
              <BranchFilter loading={metadataState.facets==='loading'} error={metadataState.facets==='error'} onRetry={loadMeta} branches={facets.branches} selected={branchFilter} onChange={setBranchFilter}/>
              <ToolFilter loading={metadataState.facets==='loading'} error={metadataState.facets==='error'} onRetry={loadMeta} tools={facets.tools} selected={toolFilters} onChange={setToolFilters}/>
            </div>
          </header>
          {(activeChips.length>0||!filterDefaults)&&<div className="active-filters" aria-label="Active filters">
            {activeChips.map(c=><span className="active-chip" key={c.key} title={c.title}>{c.icon}<span>{c.label}</span><button type="button" onClick={c.clear} aria-label={`Remove filter ${c.label}`}><X size={12}/></button></span>)}
            {!filterDefaults&&<button type="button" className="text-button" onClick={clearAllFilters}>Clear all</button>}
          </div>}
          {notice&&<div className="notice" role="status"><Check size={15}/><span>{notice}</span><button onClick={()=>setNotice('')} aria-label="Dismiss"><X size={14}/></button></div>}
          {syncError&&<div className="error-strip" role="alert"><CircleHelp size={15}/><span>{syncError}</span><button onClick={()=>setSyncError('')} aria-label="Dismiss"><X size={14}/></button></div>}
          <div className="metadata-indicators">{metadataStatus('facets','Loading filters…')}</div>

          <div className="browser-grid">
            <section className="session-column" aria-label="Sessions">
              {developerSearchActive?<DeveloperSearch key={`${savedSearchRun}:${reviewRevision}`} query={workLink?'':query} filters={developerFilters} mode={workLink?'sessions':developerResultMode} onModeChange={setDeveloperResultMode}
                selected={selected} onOpen={openDeveloperResult} onQuickLook={setQuickLookId} onToggleStar={toggleSessionStar} starPending={starPending} refreshKey={`${reportRevision}:${searchRevision}`}/>:<>
              <div className="list-head">
                <span className="list-count">{loading&&!sessions.length?'Loading…':`${total.toLocaleString()} ${query?'results':total===1?'session':'sessions'}`}</span>
                <div className="sort-anchor" ref={sortAnchorRef}><button className="text-button" onClick={()=>setSortOpen(!sortOpen)} aria-expanded={sortOpen} aria-label="Sort sessions">{{recent:'Most recent',oldest:'Oldest',longest:'Longest',messages:'Most messages'}[sortOrder]}<ChevronDown size={13}/></button>{sortOpen&&<div className="sort-menu">{[{value:'recent',label:'Most recent'},{value:'oldest',label:'Oldest'},{value:'longest',label:'Longest'},{value:'messages',label:'Most messages'}].map(opt=><button key={opt.value} className={`sort-menu-item ${sortOrder===opt.value?'sort-menu-active':''}`} onClick={()=>{setSortOrder(opt.value);setSortOpen(false);}}><span>{opt.label}</span>{sortOrder===opt.value&&<Check size={13}/>}</button>)}</div>}</div>
                <button type="button" className="icon-button" title="Export sessions" aria-label="Export sessions" onClick={()=>setExportOpen(true)}><Download size={15}/></button>
              </div>
              {workLink&&<p className="developer-search-hint">Showing sessions linked to this PR or issue.</p>}
              <div className="session-list" data-session-list tabIndex={0} role="region" aria-label="Session list">
                {loading&&<div className="session-loading" role="status" aria-live="polite">{[0,1,2,3].map(item=><div className="session-skeleton" key={item}><span className="skeleton-line skeleton-agent"/><span className="skeleton-line skeleton-title"/><span className="skeleton-line skeleton-meta"/></div>)}</div>}
                {/* eslint-disable-next-line react-hooks/refs -- selectSession reads navigation state only when the button is clicked. */}
                {!loading&&groups.map(g=><div className="date-group" key={g.label}><div className="date-label">{g.label}</div>{g.items.map(s=><div key={s.id} className="session-card-wrap"><button type="button" data-session-navigation data-session-id={s.id} className={`session-card ${String(selected)===String(s.id)?'session-selected':''}`} aria-current={String(selected)===String(s.id)?'true':undefined} onClick={()=>selectSession(s.id)}>
                  <div className="card-top"><span className={`agent-dot ${agentColors[s.agent]||'gray'}`}/><span className="card-agent">{s.product||familyLabel(s.agent)}</span>{Boolean(s.is_subagent)&&<span className="host-chip">Subagent</span>}{s.host&&<span className="host-chip" title={`Recorded on ${s.host}`}><Server size={10}/>{s.host}</span>}<span className="card-time">{parseDate(s.last_event_at||s.started_at)?.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})||'—'}</span></div>
                  <strong className="session-title">{s.title||'Untitled session'}</strong>
                  {Boolean(s.archived)&&<span className="host-chip">Archived</span>}
                  <div className="card-meta"><span title={s.project||s.cwd}><Folder size={12}/>{shortPath(s.project||s.cwd)}</span>{s.branch&&<span><GitBranch size={12}/>{s.branch}</span>}{s.tags?.map(tag=><span className="tag-chip" key={tag}>{tag}</span>)}</div>
                </button><QuickLookButton title={s.title} onClick={()=>setQuickLookId(s.id)}/><button type="button" className={`card-star ${s.starred?'is-starred':''}`} aria-label={`${s.starred?'Unstar':'Star'} ${s.title||'session'}`} aria-pressed={Boolean(s.starred)} title={s.starred?'Unstar':'Star'} disabled={starPending.has(s.id)} onClick={e=>{e.stopPropagation();toggleSessionStar(s);}}><Star size={14} fill={s.starred?'currentColor':'none'}/></button></div>)}</div>)}
                {!loading&&!sessions.length&&<div className="empty-list"><div className="empty-orb"><MessageSquareText size={20}/></div><strong>{query||!filterDefaults?'No matching sessions':'Your library is empty'}</strong><p>{query||!filterDefaults?'Try another search or clear a filter.':'Refresh histories to import sessions from this computer and your SSH hosts.'}</p>{!filterDefaults?<button className="btn" onClick={clearAllFilters}>Clear filters</button>:!query&&<button className="btn primary" disabled={sync.running||syncStarting} onClick={()=>startSync()}><RefreshCw size={14}/>Refresh histories</button>}</div>}
              </div>
              {total>PAGE_SIZE&&<div className="list-footer"><span>{`${(page*PAGE_SIZE)+1}–${(page*PAGE_SIZE)+sessions.length} of ${total.toLocaleString()}`}</span><div className="pagination-controls"><button aria-label="Previous page" disabled={page===0||loading} onClick={()=>setPage(current=>Math.max(0,current-1))}><ChevronLeft size={14}/></button><button aria-label="Next page" disabled={(page+1)*PAGE_SIZE>=total||loading} onClick={()=>setPage(current=>current+1)}><ChevronRight size={14}/></button></div></div>}
              </>}
            </section>

            <PanelResize layout={readingLayout} setting="listWidth" label="Session list width" className="list-resize"/>
            <section className="detail-column" aria-label="Session" tabIndex={-1}>
              <ReadingControls layout={readingLayout} canFocus={Boolean(selected)} title={(hasSelectedDetail&&detail.session.title)||'Conversation'} onSearch={selected?()=>{readingLayout.update({searchVisible:true});focusAfterRender('[aria-label="Search this session"]');}:null}
                onBrowse={()=>{readingLayout.update({focusMode:false,listHidden:false});navigate({selected:null,selectionExplicit:true});}}/>

              {hasSelectedDetail&&<SessionSearch key={detail.session.id} sessionId={detail.session.id} onOpen={openSearchEntry}/>}
              {hasSelectedDetail?<>
                <div className="detail-header">
                  <div className="detail-agent-line"><span className={`agent-dot ${agentColors[detail.session.agent]||'gray'}`}/><span>{detail.session.product||familyLabel(detail.session.agent)}</span>{detail.session.host&&<span className="host-chip"><Server size={11}/>{detail.session.host}</span>}<span className="detail-sep">·</span><span>{relativeDate(detail.session.last_event_at||detail.session.started_at)}</span></div>
                  <div className="detail-title-row">
                    <h2>{detail.session.title||'Untitled session'}</h2>
                    <div className="detail-header-actions">
                      <button type="button" className={`icon-button ${detail.session.starred?'is-starred':''}`} aria-pressed={Boolean(detail.session.starred)} title={detail.session.starred?'Unstar':'Star'} aria-label={detail.session.starred?'Unstar session':'Star session'} onClick={()=>toggleSessionStar(detail.session)}><Star size={15} fill={detail.session.starred?'currentColor':'none'}/></button>
                      <button type="button" className="icon-button" title="Export this session" aria-label="Export this session" onClick={()=>{setExportScope('session');setExportOpen(true);}}><Download size={15}/></button>
                      <button type="button" className="btn" title={detail.session.host?`Open the workspace on ${detail.session.host} with VS Code Remote-SSH`:'Open the workspace in VS Code'} onClick={openInEditor}><Code2 size={14}/><span>VS Code</span></button>
                      <button type="button" className="btn primary" title="Resume this session in its agent CLI" onClick={openResume}><Terminal size={14}/><span>Resume</span></button>
                      {optionalFeatures.continuationEnabled&&<button type="button" className="btn" title="Start a new session in another harness with reviewed context" onClick={()=>startContinuation()}><ArrowRight size={14}/><span>Continue in…</span></button>}
                    </div>
                  </div>
                  <div className="detail-subline"><span className="mono" title={detail.session.cwd||detail.session.project}><Folder size={13}/>{detail.session.cwd||shortPath(detail.session.project)}</span>
                    {detail.session.branch?.trim()&&(detail.session.project
                      ? <button type="button" className="branch-session-button" title="Other sessions on this branch" aria-label="Other sessions on this branch" onClick={()=>setBranchSessionsId(detail.session.id)}><GitBranch size={13}/><span>{detail.session.branch}</span><ChevronDown size={11}/></button>
                      : <span><GitBranch size={13}/>{detail.session.branch}</span>)}
                    {detail.session.model&&<span><Sparkles size={13}/>{detail.session.model}</span>}</div>
                  <div className="session-annotations">{(detail.session.tags||[]).map(tag=><button type="button" className="tag-chip removable" key={tag} disabled={annotationBusy} title={`Remove tag ${tag}`} aria-label={`Remove tag ${tag}`} onClick={()=>updateAnnotations({tags:detail.session.tags.filter(t=>t!==tag)})}>{tag}<X size={11}/></button>)}<form className="tag-form" onSubmit={e=>{e.preventDefault();if(tagDraft.trim())updateAnnotations({tags:[...(detail.session.tags||[]),tagDraft.trim()]});}}><Tag size={12}/><input value={tagDraft} onChange={e=>setTagDraft(e.target.value)} maxLength={80} placeholder="Add tag" aria-label="New session tag" disabled={annotationBusy}/></form></div>
                  <SessionReview key={detail.session.id} sessionId={detail.session.id} onChange={reviewChanged} onFind={findWorkLink}
                    onUseNote={optionalFeatures.continuationEnabled?startContinuation:undefined}/>
                </div>
                <div className="transcript-toolbar">
                  <div className="segmented" role="tablist" aria-label="Transcript view">
                    {[['conversation','Conversation',<MessageSquareText size={12} key="c"/>],['prompts','Prompts',<User size={12} key="p"/>],['log','Full log',<Layers3 size={12} key="l"/>]].map(([key,label,icon])=><button key={key} role="tab" aria-selected={transcriptView===key} className={`transcript-toggle ${transcriptView===key?'active':''}`} onClick={()=>setTranscriptView(key)}>{icon}{label}{key==='prompts'&&<b>{turns.filter(t=>t.prompt).length}</b>}</button>)}
                  </div>
                  {transcriptView==='log'&&<div className="transcript-filters segmented" role="group" aria-label="Filter transcript entries">
                    {[['all','All',null],['user','You',<User size={12} key="u"/>],['assistant','Agent',<Bot size={12} key="a"/>],['tool','Tools',<Terminal size={12} key="t"/>],['event','Events',<Layers3 size={12} key="e"/>]].map(([key,label,icon])=><button key={key} className={`transcript-toggle ${entryFilter===key?'active':''}`} aria-pressed={entryFilter===key} onClick={()=>setEntryFilter(c=>key==='all'||c===key?'all':key)}>{icon}{label}<b>{entryCounts[key]}</b></button>)}
                  </div>}
                </div>
                {detailTotalPages>1&&<TranscriptPagination key={detail.session.id} page={detailSafePage} totalPages={detailTotalPages}
                  busy={isDetailLoading} onPageChange={gotoDetailPage}/>}
                <div className={`transcript-scroll transcript-${transcriptView}`} ref={transcriptRef} tabIndex={0} role="region" aria-label="Transcript" aria-busy={isDetailLoading}>
                  {isDetailLoading?<div className="transcript-empty" role="status"><LoaderCircle className="spin" size={18}/><strong>Loading transcript page…</strong></div>
                  :detailError?<div className="transcript-empty" role="alert"><strong>{detailError}</strong><button type="button" className="btn" onClick={()=>loadDetail()}>Retry</button></div>
                  :<>
                  {transcriptView!=='log'&&detail.entries.some(entry=>entry.deferred)&&<div className="event-note">Some entries need to be opened individually. <button type="button" className="text-button" onClick={()=>{setEntryFilter('all');setTranscriptView('log');}}>Open full log</button></div>}
                  {transcriptView==='conversation'&&(turns.length?<Conversation turns={turns} agentName={detail.session.product||familyLabel(detail.session.agent)} agentColor={agentColors[detail.session.agent]||'gray'} onBookmark={bookmarkEntry}/>:<div className="transcript-empty"><div className="empty-orb"><MessageSquareText size={20}/></div><strong>No conversation on this page</strong><span>Open the full log to see this page&apos;s events.</span></div>)}
                  {transcriptView==='prompts'&&(turns.some(t=>t.prompt)?<PromptIndex turns={turns} onOpen={openTurn}/>:<div className="transcript-empty"><div className="empty-orb"><User size={20}/></div><strong>No prompts on this page</strong><span>The agent continued without a new prompt here.</span></div>)}
                  {transcriptView==='log'&&detailEntries.map(e=>{
                    const role=e.role||'event';const isAssistant=role==='assistant';const isUser=role==='user';
                    const {tools:toolsVisible,text:textParts,special}=transcriptParts(e);
                    const isCollapsed=collapsedEntries.has(e.id);
                    const firstText=textParts[0]?.text?.replace(/\s+/g,' ').trim();
                    // Agents log tool results under the user role; show them as tool output.
                    const toolOnly=!textParts.length&&hasToolActivity(e);
                    const kind=role==='tool'||toolOnly?'tool':isUser?'user':isAssistant?'assistant':'system';
                    return <article id={`entry-${e.id}`} className={`transcript-entry ${kind}-entry ${e.id===searchEntry?'search-target':''}`} key={e.id}>
                      <div className="message-head">
                        <button type="button" className="message-expander" onClick={()=>toggleCollapse(e.id)} aria-expanded={!isCollapsed} title={isCollapsed?'Expand':'Collapse'}>
                        <span className="message-avatar">{kind==='user'?<User size={13}/>:kind==='assistant'?<Bot size={13}/>:<Terminal size={12}/>}</span>
                        <strong>{kind==='user'?'You':kind==='assistant'?(detail.session.product||'Agent'):kind==='tool'?'Tool output':'Event'}</strong>
                        {kind==='system'&&e.kind&&<span className="event-kind">{e.kind.replaceAll('_',' ')}</span>}
                        <span className="message-time">{e.occurred_at?parseDate(e.occurred_at)?.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''}</span>
                        {isCollapsed&&<span className="collapsed-preview">{firstText||special[0]?.text||toolsVisible[0]?.tool_name||''}</span>}
                        <ChevronDown size={14} className={`message-collapse-chevron ${isCollapsed?'collapsed':''}`}/>
                        </button>
                        <button type="button" className="copy-entry" disabled={e.deferred} onClick={()=>copyEntry(e)} title="Copy as Markdown" aria-label="Copy message as Markdown">{copiedEntry===e.id?<Check size={13}/>:<Copy size={13}/>}</button>
                        {kind!=='system'&&<MessageBookmarkButton onClick={()=>bookmarkEntry(e)}/>}
                      </div>
                      {!isCollapsed&&<div className="message-content">
                        {e.deferred&&<div className="event-note">
                          <button type="button" className="btn" disabled={entryRead?.busy&&entryRead?.token===detail.readToken} onClick={()=>loadDeferredEntry(e)}>
                            {entryRead?.id===e.id&&entryRead?.token===detail.readToken&&entryRead.busy?'Loading entry…':'Load full entry'}
                          </button>
                          {entryRead?.id===e.id&&entryRead?.token===detail.readToken&&entryRead.error&&<p role="alert">{entryRead.error}</p>}
                        </div>}
                        {textParts.map((p,j)=>kind==='tool'?<TextPanel key={p.id||j} label="Tool output" text={p.text}/>:<div className="message-text markdown-body" key={p.id||j}><Markdown text={p.text}/></div>)}
                        {special.map((p,j)=><TextPanel key={p.id||j} label={p.kind==='tool_result'?'Tool output':p.kind.replaceAll('_',' ')} text={p.kind==='tool_result'&&p.text!=null?p.text:p.data_json?formatData(p.data_json):p.text||'Tool activity recorded'}/>)}
                        {toolsVisible.map(t=><ToolActivity key={t.id} tool={t} initiallyOpen/>)}
                        {!textParts.length&&!special.length&&!toolsVisible.length&&role==='event'&&<div className="event-note"><span>{e.payload_json&&formatData(e.payload_json)}</span></div>}
                      </div>}
                    </article>;
                  })}
                  {transcriptView==='log'&&!detailEntries.length&&<div className="transcript-empty"><div className="empty-orb"><FileCode2 size={20}/></div><strong>No {entryFilter==='all'?'displayable':entryFilter==='assistant'?'agent':entryFilter} entries on this page</strong><span>{entryFilter!=='all'?'Show all entries to see the rest.':'Session details are still shown above.'}</span></div>}
                  <div className="transcript-end">{detailSafePage>=detailTotalPages?'End of session':`Page ${detailSafePage} of ${detailTotalPages}`}</div>
                  </>}
                </div>
              </>:isDetailLoading?<div className="detail-loading" role="status" aria-live="polite"><LoaderCircle className="spin" size={18}/><span>Loading session…</span></div>:<div className="detail-placeholder"><div className="empty-orb"><MessageSquareText size={22}/></div><h2>{detailError?'Could not load this session':'No session selected'}</h2><p>{detailError||'Pick a session from the list to read the full conversation.'}</p></div>}
            </section>
          </div>
        </div>
      )}
    </main>
    {exportOpen&&<TranscriptExportDialog dialogRef={exportDialogRef} scope={exportScope} format={exportFormat} busy={exportBusy} stopping={exportStopping} stopped={exportStopped} progress={exportProgress}
      developerSearch={developerSearchActive} total={total} session={!isDetailLoading?detail?.session:null} includeStats={includeStats} includeTools={includeExportTools} includeRaw={includeRawExport} error={exportError}
      onScope={scope=>{setExportScope(scope);setExportError('');}} onFormat={changeExportFormat} onTools={setIncludeExportTools} onRaw={setIncludeRawExport}
      onStats={value=>{setIncludeStats(value);try{localStorage.setItem(storageKey('export-stats'),String(value));}catch{setExportError('Could not save the export preference.');}}}
      onSave={runExport} onStop={stopExport} onClose={closeTranscriptExport}/>}
    {resumeOpen&&<div className="export-backdrop" onClick={e=>{if(e.target===e.currentTarget&&!resumeBusy)setResumeOpen(false);}}><div ref={resumeDialogRef} className="export-dialog resume-dialog" role="dialog" aria-modal="true" aria-labelledby="resume-title" onKeyDown={e=>{if(e.key==='Escape'&&!resumeBusy)setResumeOpen(false);}}><div className="export-heading"><h2 id="resume-title">Resume session</h2><button type="button" className="icon-button" aria-label="Close resume" disabled={resumeBusy} onClick={()=>setResumeOpen(false)}><X size={17}/></button></div>{detail&&<p className="resume-sub">{familyLabel(detail.session.agent)} · {detail.session.title||'Untitled session'}</p>}{resumeTerminals.length>0&&<ExportSelect label="Terminal" value={resumeTerminal} disabled={resumeBusy} onChange={changeResumeTerminal} options={resumeTerminals.map(t=>({value:t.id,label:t.available?t.label:`${t.label} — not installed`,disabled:!t.available}))}/>}{resumeBusy&&!resumeInfo&&<div className="export-progress-status" role="status" aria-live="polite"><LoaderCircle className="spin" size={16}/><span>Preparing resume command…</span></div>}{resumeInfo?.displayCommand&&<pre className="resume-command">{resumeInfo.displayCommand}</pre>}{resumeInfo?.host?<p className="resume-meta">Runs on <strong>{resumeInfo.host}</strong> over SSH, in {detail?.session.cwd||'the home directory'}.</p>:resumeInfo?.cwd&&<p className="resume-meta">Working directory: {resumeInfo.cwd}{resumeInfo.cwdFallback?' (fallback)':''}</p>}{resumeInfo?.cliFound===false&&<p className="resume-meta resume-warn">Agent CLI not found. Install it or copy the command above into a terminal.</p>}{resumeInfo?.sourceExists===false&&<p className="resume-meta resume-warn">Original session file is missing; the agent may report it as not found.</p>}{(resumeInfo?.warnings||[]).map(w=><p key={w} className="resume-meta resume-warn">{w}</p>)}{resumeError&&<div className="error-strip"><CircleHelp size={15}/><span>{resumeError}</span><button onClick={()=>setResumeError('')} aria-label="Dismiss"><X size={14}/></button></div>}<div className="export-actions"><button type="button" className="btn" disabled={resumeBusy||!(resumeInfo?.displayCommand)} onClick={copyResumeCommand}>{resumeCopied?<Check size={14}/>:<Copy size={14}/>}{resumeCopied?'Copied':'Copy command'}</button><button type="button" className="btn primary" disabled={resumeBusy||!resumeInfo} onClick={launchResume}>{resumeBusy?<LoaderCircle className="spin" size={14}/>:<Terminal size={14}/>}{resumeBusy?'Working…':'Resume in terminal'}</button></div></div></div>}
  </div>;
}

function formatData(value){try{return JSON.stringify(JSON.parse(value),null,2).slice(0,6000);}catch{return String(value).slice(0,6000);}}

function entryAsMarkdown(entry){
  const sections=(entry.parts||[]).map(part=>{
    if(part.kind==='text')return part.text||'';
    if(part.kind==='tool_result')return part.text?`**Tool result**\n\n\`\`\`text\n${part.text}\n\`\`\``:'';
    const heading=part.text||part.kind?.replaceAll('_',' ')||'Session event';
    const body=part.data_json?formatData(part.data_json):'';
    return `**${heading}**${body?`\n\n\`\`\`json\n${body}\n\`\`\``:''}`;
  }).filter(Boolean);
  for(const tool of entry.tools||[]){
    sections.push(`**${tool.tool_name||'Tool'}**${tool.status?` · ${tool.status}`:''}`);
    if(tool.command_text)sections.push(`\`\`\`sh\n${tool.command_text}\n\`\`\``);
    if(tool.arguments_json)sections.push(`\`\`\`json\n${formatData(tool.arguments_json)}\n\`\`\``);
    if(tool.result_text)sections.push(`\`\`\`text\n${tool.result_text}\n\`\`\``);
  }
  if(!sections.length&&entry.payload_json)sections.push(`\`\`\`json\n${formatData(entry.payload_json)}\n\`\`\``);
  return sections.join('\n\n')||`_${entry.kind?.replaceAll('_',' ')||'Session event'}_`;
}

class ErrorBoundary extends React.Component {
  constructor(props){super(props);this.state={error:null};}
  static getDerivedStateFromError(error){return {error};}
  componentDidCatch(error,info){window.dispatchEvent(new Event(READY_EVENT));console.error('[boot] React error:',error,info);}
  render(){
    if(this.state.error){
      return <div className="startup-error"><h2>{BRAND.name} failed to start</h2><p>{String(this.state.error?.message||this.state.error)}</p><button className="btn" onClick={()=>window.location.reload()}>Reload</button></div>;
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')).render(<React.StrictMode><ErrorBoundary><App/></ErrorBoundary></React.StrictMode>);
