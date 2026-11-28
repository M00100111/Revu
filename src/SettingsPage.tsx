import BooleanSetting from './BooleanSetting';
import ChatRuntimeSettings from './ChatRuntimeSettings';
import {ChatToolbarSettings,type useChatToolbarSettings} from './ChatToolbarSettings';
import { useEffect, useState } from 'react';
import ResizeHandle from './ResizeHandle';
import type { FileTabOverflow } from './tabLayout';
import {setGitPreference, useGitPreferences} from './gitPreferences';

export type SettingsCategory='system'|'interaction'|'editor'|'git'|'appearance'|'activity-bar'|'chat';

function GitSettings() {
  const {followActiveProject, commandHistoryLimit, autoFetch} = useGitPreferences();
  const [draft, setDraft] = useState(String(commandHistoryLimit));
  useEffect(() => setDraft(String(commandHistoryLimit)), [commandHistoryLimit]);

  function saveHistoryLimit() {
    const limit = Number(draft);
    if (/^\d+$/.test(draft) && Number.isSafeInteger(limit) && limit > 0) {
      setGitPreference('commandHistoryLimit', limit);
      setDraft(String(limit));
    } else {
      setDraft(String(commandHistoryLimit));
    }
  }

  const followTip = 'Open Git with the active project.';
  const historyTip = 'Maximum number of Git commands saved per repository.';
  const fetchTip = 'Keep remote branches up to date.';
  return <>
    <h1>Git</h1>
    <BooleanSetting label="Follow Active Project" description={followTip} tooltip={followTip}
      value={followActiveProject} onChange={value => setGitPreference('followActiveProject', value)}/>
    <label className="setting-row" title={historyTip}>
      <span><strong>Command history limit</strong><small>{historyTip}</small></span>
      <input className="setting-number-input" type="number" min={1} step={1} inputMode="numeric"
        aria-label="Command history limit" value={draft} onChange={event => setDraft(event.target.value)}
        onBlur={saveHistoryLimit} onKeyDown={event => {
          if (event.key === 'Enter') {event.preventDefault(); event.currentTarget.blur();}
        }}/>
    </label>
    <BooleanSetting label="Auto Fetch" description={fetchTip} tooltip={fetchTip}
      value={autoFetch} onChange={value => setGitPreference('autoFetch', value)}/>
  </>;
}

function FontSizeSetting({fontSize,onChange}:{fontSize:number;onChange:(value:number)=>void}){
  const [draft,setDraft]=useState(String(fontSize));
  useEffect(()=>setDraft(String(fontSize)),[fontSize]);
  const commit=()=>{
    const value=Number(draft);
    if(!/^\d+$/.test(draft)||!Number.isInteger(value)||value<10||value>24){
      setDraft(String(fontSize));return;
    }
    onChange(value);setDraft(String(value));
  };
  return <input className="setting-number-input" type="text" inputMode="numeric" value={draft}
    aria-label="Font size" onChange={event=>{if(/^\d{0,2}$/.test(event.target.value))setDraft(event.target.value);}}
    onBlur={commit} onKeyDown={event=>{
      if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}
    }}/>;
}

function ThemeColorSetting({value,label,onChange}:{value:string;label:string;onChange:(value:string)=>void}){
  const [draft,setDraft]=useState(value);
  useEffect(()=>setDraft(value),[value]);
  const commit=()=>{
    const next=draft.toUpperCase();
    if(!/^#[0-9A-F]{6}$/.test(next)){setDraft(value);return;}
    onChange(next);setDraft(next);
  };
  return <div className="theme-color-setting">
    <i style={{background:value}}/>
    <input className="setting-text-input" type="text" value={draft} maxLength={7} aria-label={label}
      spellCheck={false} onChange={event=>{const next=event.target.value.toUpperCase();setDraft(next);if(/^#[0-9A-F]{6}$/.test(next))onChange(next);}} onBlur={commit}
      onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}}}/>
  </div>;
}

export function SettingsSidebar({width,onResize,category,onCategoryChange}:{
  width:number;onResize:(width:number)=>void;category:SettingsCategory;
  onCategoryChange:(category:SettingsCategory)=>void;
}){
  return <aside className="explorer" style={{width}}>
    <header className="explorer-header"><span>Settings</span></header>
    <nav className="settings-categories" aria-label="Settings categories">
      <button className={category==='interaction'?'active':''} onClick={()=>onCategoryChange('interaction')}>Interaction</button>
      <button className={category==='appearance'?'active':''} onClick={()=>onCategoryChange('appearance')}>Appearance</button>
      <button className={category==='activity-bar'?'active':''} onClick={()=>onCategoryChange('activity-bar')}>Activity Bar</button>
      <button className={category==='system'?'active':''} onClick={()=>onCategoryChange('system')}>System</button>
      <button className={category==='editor'?'active':''} onClick={()=>onCategoryChange('editor')}>Editor</button>
      <button className={category==='git'?'active':''} onClick={()=>onCategoryChange('git')}>Git</button>
      <button className={category==='chat'?'active':''} onClick={()=>onCategoryChange('chat')}>Chat</button>
    </nav>
    <ResizeHandle width={width} onResize={onResize}/>
  </aside>;
}

export default function SettingsPage({closeToTray,onCloseToTrayChange,chatAtTop,onChatAtTopChange,category,chatToolbar,syncWidths,onChange,mixed,onModeChange,hideSingleProjectTabs,onHideSingleProjectTabsChange,fontSize,
  onFontSizeChange,onResetEditor,previewMode,onPreviewModeChange,fileTabOverflow,onFileTabOverflowChange,dark,onThemeChange,
  showThemeSwitcher,onShowThemeSwitcherChange,showDockButton,onShowDockButtonChange,lightThemeColor,darkThemeColor,onLightThemeColorChange,onDarkThemeColorChange,onResetThemeColors}:{
  closeToTray:boolean|null;onCloseToTrayChange:(value:boolean)=>void;
  chatAtTop:boolean;onChatAtTopChange:(value:boolean)=>void;
  category:SettingsCategory;syncWidths:boolean;onChange:(value:boolean)=>void;
  chatToolbar:ReturnType<typeof useChatToolbarSettings>;
  mixed:boolean;onModeChange:(mixed:boolean)=>void;hideSingleProjectTabs:boolean;
  onHideSingleProjectTabsChange:(value:boolean)=>void;fontSize:number;
  onFontSizeChange:(value:number)=>void;onResetEditor:()=>void;
  previewMode:boolean;onPreviewModeChange:(value:boolean)=>void;
  fileTabOverflow:FileTabOverflow;onFileTabOverflowChange:(value:FileTabOverflow)=>void;
  dark:boolean;onThemeChange:(dark:boolean)=>void;showThemeSwitcher:boolean;onShowThemeSwitcherChange:(value:boolean)=>void;
  showDockButton:boolean;onShowDockButtonChange:(value:boolean)=>void;
  lightThemeColor:string;darkThemeColor:string;onLightThemeColorChange:(value:string)=>void;
  onDarkThemeColorChange:(value:string)=>void;onResetThemeColors:()=>void;
}){
  return <main className="main settings-main">
    <div className="settings-content">
      {category==='interaction'?<>
        <h1>Interaction</h1>
        <BooleanSetting label="Sync sidebar widths" description="Use the same width for File, Review, Git, and Settings."
          value={syncWidths} onChange={onChange}/>
      </>:category==='system'?<>
        <h1>System</h1>
        <BooleanSetting label="Close to system tray" description="Keep Revu running in the system tray when you close the main window."
          value={closeToTray===true} disabled={closeToTray===null} onChange={onCloseToTrayChange}/>
      </>:category==='editor'?<>
        <div className="settings-title-row"><h1>Editor</h1><button onClick={onResetEditor}>Reset</button></div>
        <div className="setting-row">
          <span><strong>Editor tab mode</strong><small>Keep file tabs separated by project or show them together.</small></span>
          <div className="setting-options" role="group" aria-label="Editor tab mode">
            <button className={!mixed?'active':''} onClick={()=>onModeChange(false)}>Isolated</button>
            <button className={mixed?'active':''} onClick={()=>onModeChange(true)}>Mixed</button>
          </div>
        </div>
        <BooleanSetting label="Hide project tabs for single project" disabled={mixed}
          description={mixed?'Available only in Isolated mode.':'Hide the project tab row when only one project is open.'}
          value={hideSingleProjectTabs} onChange={onHideSingleProjectTabsChange}/>
        <div className="setting-row">
          <span><strong>File tab overflow</strong><small>Choose how file tabs behave when they no longer fit.</small></span>
          <div className="setting-options" role="group" aria-label="File tab overflow">
            <button className={fileTabOverflow==='scroll'?'active':''} onClick={()=>onFileTabOverflowChange('scroll')}>Scroll</button>
            <button className={fileTabOverflow==='wrap'?'active':''} onClick={()=>onFileTabOverflowChange('wrap')}>Wrap automatically</button>
          </div>
        </div>
        <div className="setting-row">
          <span><strong>File Open Mode</strong><small>Choose how files open from the file tree.</small></span>
          <div className="setting-options" role="group" aria-label="File Open Mode">
            <button aria-pressed={previewMode} className={previewMode?'active':''} onClick={()=>onPreviewModeChange(true)}>Preview</button>
            <button aria-pressed={!previewMode} className={!previewMode?'active':''} onClick={()=>onPreviewModeChange(false)}>Keep Open</button>
          </div>
        </div>
        <label className="setting-row">
          <span><strong>Font size</strong><small>Set the editor font size from 10 to 24 pixels.</small></span>
          <FontSizeSetting fontSize={fontSize} onChange={onFontSizeChange}/>
        </label>
        <div className="font-preview" style={{fontSize}}>const preview = 'Revu';</div>
      </>:category==='git'?<GitSettings/>:category==='appearance'?<>
        <div className="settings-title-row"><h1>Appearance</h1><button onClick={onResetThemeColors}>Reset</button></div>
        <div className="setting-row">
          <span><strong>Color theme</strong><small>Choose the application color theme.</small></span>
          <div className="setting-options" role="group" aria-label="Color theme">
            <button className={!dark?'active':''} onClick={()=>onThemeChange(false)}>Light</button>
            <button className={dark?'active':''} onClick={()=>onThemeChange(true)}>Dark</button>
          </div>
        </div>
        <div className="setting-row">
          <span><strong>Light theme color</strong><small>Set the light theme background using #RRGGBB.</small></span>
          <ThemeColorSetting value={lightThemeColor} label="Light theme color" onChange={onLightThemeColorChange}/>
        </div>
        <div className="setting-row">
          <span><strong>Dark theme color</strong><small>Set the dark theme background using #RRGGBB.</small></span>
          <ThemeColorSetting value={darkThemeColor} label="Dark theme color" onChange={onDarkThemeColorChange}/>
        </div>
      </>:category==='chat'?<>
        <ChatRuntimeSettings/>
        <ChatToolbarSettings {...chatToolbar}/>
      </>:<>
        <h1>Activity Bar</h1>
        <div className="setting-row">
          <span><strong>Chat placement</strong><small>Place Chat above File (Top) or above Notifications (Default).</small></span>
          <div className="setting-options" role="group" aria-label="Chat placement">
            <button aria-pressed={chatAtTop} className={chatAtTop?'active':''} onClick={()=>onChatAtTopChange(true)}>Top</button>
            <button aria-pressed={!chatAtTop} className={!chatAtTop?'active':''} onClick={()=>onChatAtTopChange(false)}>Default</button>
          </div>
        </div>
        <BooleanSetting label="Merge all windows" description="Show a shortcut when Chat, Review, or Git is in a separate window."
          value={showDockButton} onChange={onShowDockButtonChange}/>
        <BooleanSetting label="Theme switcher" description="Show the theme switcher in the Activity Bar."
          value={showThemeSwitcher} onChange={onShowThemeSwitcherChange}/>
      </>}
    </div>
  </main>;
}
