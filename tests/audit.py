"""Run only against a private temporary copy, never an existing server."""
from pathlib import Path
from datetime import datetime, timedelta, timezone
import base64, os, shutil, sqlite3, subprocess, tempfile, socket, time, requests
from contextlib import contextmanager
ROOT=Path(__file__).resolve().parents[1]
@contextmanager
def sandbox():
 with tempfile.TemporaryDirectory() as tmp:
  dest=Path(tmp)
  for name in ['src','public','data']: shutil.copytree(ROOT/name,dest/name)
  shutil.copy(ROOT/'server.js',dest)
  with socket.socket() as sock:
   sock.bind(('127.0.0.1',0))
   port=sock.getsockname()[1]
  url=f'http://127.0.0.1:{port}'
  proc=subprocess.Popen(['node','server.js'],cwd=tmp,env={'PYTHONPATH':os.environ.get("PYTHONPATH",""),'PATH':os.environ['PATH'],'PORT':str(port),'HOME':tmp,'NODE_PATH':str(ROOT/'node_modules')})
  try:
   for attempt in range(200):
    if proc.poll() is not None: raise RuntimeError('Startup failed')
    try:
     if requests.get(url,timeout=1).ok: break
    except requests.RequestException: time.sleep(.1)
   db=sqlite3.connect(dest/'data/medtrack.db')
   try: yield url,db
   finally: db.close()
  finally: proc.terminate();proc.wait()

def audit(url,db):
 tokens={}
 def req(who,path,body=None,status=200,method=None):
  verb=method or ('GET' if body is None else 'POST')
  res=requests.request(verb,url+'/api/'+path,json=body,headers={'Authorization':'Bearer '+tokens.get(who,'')},timeout=50)
  print(who,verb,path,res.status_code,flush=True)
  assert res.status_code==status,(path,res.status_code,res.text[:180])
  return res.json() if 'json' in res.headers['Content-Type'] else res.text
 def sql(q,*args):return db.execute(q,args).fetchone()[0]
 def patch(who,path,body,status=200):return req(who,path,body,status,'PATCH')
 req('-','auth/me',status=401)
 req('-','auth/login',dict(email='invalid@example.org',password=''),401)
 req('-','auth/reset-password',dict(email='wrong'),400)
 req('-','auth/reset-password',dict(email='qa@example.org'),503)
 for who,email in [('admin','admin@medtrack.org'),('patient','clara.henderson@mail.org'),('doctor','e.vance@medtrack.org')]:
  data=req('-','auth/login',dict(email=email,password='medtrack123',portalRole=who))
  tokens[who]=data['token']
  assert req(who,'auth/me')['user']['role']==who
  settings=req(who,'settings')
  patch(who,'settings',dict(preferences={'qa':True}))
  assert req(who,'settings')['user']['preferences']['qa']
 a,d,p='admin','doctor','patient'
 req('-','auth/login',dict(email='clara.henderson@mail.org',password='medtrack123',portalRole='Doctor'),403)
 req(p,'admin/overview',status=403)
 req(d,'admin/analytics',status=403)
 req(a,'patient/overview',status=403)
 req(p,'patients',status=403)
 req(p,'search?q=QA',status=403)
 patch(p,'settings',dict(hospital={'hospitalName':'QA'}),403)
 assert requests.post(url+'/api/auth/login',data='{').status_code==400
 db.execute("insert into approvals(title,subtitle,action_label,status) values('QA','QA','Approve','Pending')")
 approval=sql('select last_insert_rowid()')
 db.execute("insert into alerts(title,description,severity,time_label,resolved) values('QA','QA','error','now',0)")
 alert=sql('select last_insert_rowid()')
 db.commit()
 start=req(a,'admin/overview')
 assert any(x['id']==alert for x in start['alerts'])
 req(a,f'admin/alerts/{alert}/resolve',{})
 req(a,f'admin/approvals/{approval}/action',dict(status='Approved'))
 assert sql('select resolved from alerts where id=?',alert)==1
 assert sql('select status from approvals where id=?',approval)=='Approved'
 patch(a,'settings',dict(hospital={'icuAlertThreshold':'50'}))
 assert any(item['title']=='ICU utilization threshold reached' for item in req(a,'admin/overview')['alerts'])
 patch(a,'settings',dict(hospital={'icuAlertThreshold':'100'}))
 assert not any(item['title']=='ICU utilization threshold reached' for item in req(a,'admin/overview')['alerts'])
 req(a,'patients',dict(full_name='QA',age=-1,gender='Female'),400)
 pid=req(a,'patients',dict(full_name="QA O'Neil",age=31,gender='Female'),201)['patient']['id']
 patch(a,f'patients/{pid}',dict(phone='5550123'))
 assert req(d,f'patients/{pid}')['patient']['phone']=='5550123'
 assert "QA O'Neil" in req(a,'admin/export')
 assert any(row['id']==pid for row in req(a,'search?q=QA')['results'])
 assert req(d,'patients')['patients']
 assert req(a,'search?q=qa-missing-record')['results']==[]
 req(a,'patients/99999999',status=404)
 assert req(a,'beds?q=not-a-real-bed')['total']==0
 req(a,'beds?page=0',status=400)
 walk=req(d,'consultations',dict(patient_name='QA Walk In',age=20,gender='Male'),201)
 assert walk['consultation']['patient_id']==walk['patient']['id']
 doctor=dict(full_name='Dr. QA',email='qa@example.org',password='demo-only-long-phrase')
 req(a,'doctors',{**doctor,'password':'tiny'},400)
 did=req(a,'doctors',doctor,201)['doctor']['id']
 req(a,'doctors',doctor,409)
 tokens['newdoctor']=req('-','auth/login',doctor)['token']
 patch('newdoctor','consultations/'+str(walk['consultation']['id']),dict(current_step=2),403)
 req('newdoctor','auth/logout',{})
 patch(a,f'doctors/{did}/shift',{})
 assert sql('select active_shift from users where id=?',did)==0
 assert req(p,'doctors')['doctors']
 after=req(a,'admin/overview')['kpis']
 assert after['totalPatients']==sql('select count(*) from patients')==start['kpis']['totalPatients']+2
 assert after['totalDoctors']==sql("select count(*) from users where role='doctor'")
 assert after['activeDoctors']==sql("select sum(active_shift) from users where role='doctor'")
 patient=req(p,'patient/overview')['patient']['id']
 patch(p,'patient/profile',dict(phone='5550222'))
 assert req(p,'patient/overview')['patient']['phone']=='5550222'
 date=(datetime.now(timezone.utc)+timedelta(days=180)).date().isoformat()
 booking=dict(doctor_id=2,scheduled_date=date,scheduled_time='01:25 PM')
 req(p,'appointments',{**booking,'scheduled_date':'invalid'},400)
 aid=req(p,'appointments',booking,201)['appointment']['id']
 req(a,'appointments',{**booking,'patient_id':patient,'scheduled_time':'13:25'},409)
 assert all(row['patient_id']==patient for row in req(p,'appointments')['appointments'])
 assert any(row['id']==aid for row in req(d,'appointments?doctorId=2')['appointments'])
 patch(p,f'appointments/{aid}',dict(status='Cancelled'))
 assert sql('select status from appointments where id=?',aid)=='Cancelled'
 aid=req(a,'appointments',{**booking,'patient_id':pid},201)['appointment']['id']
 patch(p,f'appointments/{aid}',dict(status='Cancelled'),403)
 patch(d,f'appointments/{aid}',dict(status='Completed'))
 assert sql('select status from appointments where id=?',aid)=='Completed'
 beds=req(a,'beds?limit=500')
 assert beds['total']==len(beds['beds'])==sql('select count(*) from beds')
 assert req(d,'beds?ward=General&page=2')['beds']
 bed=next(x for x in beds['beds'] if x['status']=='Available')
 bid=bed['id']
 req(a,'beds/allocate',dict(bed_id=bid,status='bad'),400)
 req(d,'beds/allocate',dict(bed_id=bid,status='Reserved',patient_name="QA O'Neil"))
 assert req(a,'beds?q=QA')['beds'][0]['id']==bid
 assert req(a,'admin/overview')['kpis']['availableBeds']==after['availableBeds']-1
 patch(a,f'beds/{bid}',dict(status='Available'))
 assert req(a,'admin/overview')['kpis']['availableBeds']==after['availableBeds']
 req(a,'billing',dict(patient_id=pid,amount=-10),400)
 other=req(a,'billing',dict(patient_id=pid,amount=20),201)['invoice']['id']
 req(p,f'billing/{other}/pay',{},403)
 req(a,f'billing/{other}/pay',{})
 inv=req(a,'billing',dict(patient_id=patient,line_items=[dict(item='QA',qty=2,unit_price=12.5)],discount_amount=1),201)['invoice']
 assert inv['amount']==25.25
 assert req(a,'billing')['invoices']
 req(p,f"billing/{inv['id']}/pay",{})
 req(p,f"billing/{inv['id']}/pay",{},409)
 paid=sql("select sum(amount) from invoices where status='Paid'")
 assert req(a,'admin/analytics')['operationsKpis']['paidRevenue']==req(a,'admin/overview')['kpis']['hospitalRevenue']==paid
 ov=req(d,'doctor/overview')
 assert ov['kpis']['todaysAppointments']==sql("select count(*) from appointments where doctor_id=2 and scheduled_date=date('now') and status!='Cancelled'")
 cid=req(d,'consultations',dict(patient_id=patient),201)['consultation']['id']
 path=f'consultations/{cid}'
 assert req(d,'consultations')['consultations']
 patch(d,path,dict(current_step=2,complaints='cough and fever'))
 assert req(d,path)['consultation']['current_step']==2
 patch(a,'settings',dict(hospital={'aiDiagnosticsEnabled':'false'}))
 req(d,'doctor/predict',dict(complaints='cough and fever'),403)
 patch(a,'settings',dict(hospital={'aiDiagnosticsEnabled':'true'}))
 result=req(d,path+'/predict',dict(complaints='cough and fever'))
 assert result['modelUsed']!='Clinical Rules', result['modelUsed']
 print('Model:',result['modelUsed'])
 req(d,'reports/upload',dict(patient_id=patient),400)
 content=base64.b64encode(b'QA test report').decode()
 rid=req(d,'reports/upload',dict(patient_id=patient,file_name='qa.txt',content=content),201)['report']['id']
 assert req(p,f'reports/{rid}/file')['content']==content
 assert req(d,'reports')['reports']
 req(d,'consultations/'+str(walk['consultation']['id'])+'/analyze-report',dict(report_id=rid),400)
 assert req(d,'search?q=qa.txt')['results']
 req(d,path+'/analyze-report',dict(report_id=rid),400)
 params=[dict(parameter='QA measurement',result='7',indicator='Normal',abnormal=False,reference='6-8')]
 req(d,path+'/analyze-report',dict(report_id=rid,parameters=params))
 patch(d,f'reports/{rid}/signoff',{})
 assert sql('select status from medical_reports where id=?',rid)=='Signed Off'
 req(d,'prescriptions/recommend?diagnosis=cough')
 rx=dict(final_diagnosis_name='QA record',medications=[dict(name='QA placeholder',instructions='Test only',duration='Test')])
 req(d,path+'/prescribe',{},400)
 req(d,path+'/prescribe',rx,201)
 req(d,path+'/prescribe',rx,409)
 assert req(d,'prescriptions')['prescriptions']
 assert sql('select count(*) from prescriptions where consultation_id=?',cid)==1
 assert req(p,'patient/overview')['prescriptions'][0]['consultation_id']==cid
 req(p,'patient/ai-chat',dict(message='Show my appointments'))
 for who in [a,d,p]:
  req(who,'notifications')
  req(who,'notifications/read-all',{})
  assert req(who,'notifications')['unreadCount']==0
 req(d,'ml/metrics')
 req(d,'icd10/search?q=fever')
 req(d,'kaggle/status')
 req(d,'kaggle/datasets?q=hospital',status=503)
 for who in [a,d,p]:
  req(who,'auth/logout',{})
  req(who,'auth/me',status=401)
 assert sql('pragma integrity_check')=='ok'
 print('PASS')
if __name__=='__main__':
 with sandbox() as args: audit(*args)
