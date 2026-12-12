export const panelNames=['review','chat','git','github'] as const;
export type PanelWindow=typeof panelNames[number];
export const panelTitles:Record<PanelWindow,string>={chat:'Chat · Revu',review:'Review · Revu',git:'Git · Revu',github:'GitHub · Revu'};
export type PanelControl='minimize'|'maximize'|'isMaximized'|'close';

export interface PanelWindowApi {
  focus(target:PanelWindow|'main'):Promise<void>;
  close(panel:PanelWindow):Promise<void>;
  control(panel:PanelWindow,action:PanelControl):Promise<boolean>;
  onRequestMerge(listener:(panel:PanelWindow)=>void):()=>void;
  onMaximized(listener:(panel:PanelWindow,maximized:boolean)=>void):()=>void;
}
