const API='/api';
export type Role='ADMIN'|'IT_MANAGER'|'ENGINEER'|'EMPLOYEE';
export type User={id:string;name:string;email:string;role:Role;department:string;organizationId:string};
export type Ticket={_id:string;ticketNumber:string;title:string;description:string;category:string;priority:string;status:string;department:string;slaDueAt:string;createdAt:string;requesterId:any;assigneeId:any;comments:any[]};

export async function api<T=any>(path:string,options:RequestInit={}):Promise<T>{
  const headers=new Headers(options.headers);
  if(options.body && !(options.body instanceof FormData))headers.set('content-type','application/json');
  const response=await fetch(`${API}${path}`,{...options,headers,credentials:'include'});
  const contentType=response.headers.get('content-type')??'';
  if(!response.ok){const data=contentType.includes('application/json')?await response.json():{error:await response.text()};throw new Error(data.error??`Request failed (${response.status})`);}
  if(contentType.includes('application/json'))return response.json();
  return response as unknown as T;
}
export const json=(method:string,body:unknown):RequestInit=>({method,body:JSON.stringify(body)});
export function download(path:string,filename:string){fetch(`${API}${path}`,{credentials:'include'}).then(async(r)=>{if(!r.ok)throw new Error('Download failed.');const a=document.createElement('a');a.href=URL.createObjectURL(await r.blob());a.download=filename;a.click();URL.revokeObjectURL(a.href);}).catch((e)=>alert(e.message));}
