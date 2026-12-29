# Модель распознавания лиц SFace (OpenCV Zoo, Apache 2.0): face_recognition_sface_2021dec.onnx → public/face/v2 (веса int8, BatchNorm вшит в свёртки).
# Запуск из корня: положить sface.onnx рядом, python3 scripts/face/sface_to_web.py
import onnx,numpy as np,json,hashlib
from onnx import numpy_helper as H
src='sface.onnx';assert hashlib.sha256(open(src,'rb').read()).hexdigest()=='0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79'
g=onnx.load(src).graph;W={i.name:H.to_array(i).astype(np.float64) for i in g.initializer}
print({k:W[k] for k in('scalar_op1','scalar_op2')});at=lambda n:{a.name:onnx.helper.get_attribute_value(a) for a in n.attribute}
blob=bytearray();L=[]
def putq(w,axis):  # int8, свой масштаб на каждый выходной канал
    m=np.abs(w).max(axis=tuple(i for i in range(w.ndim) if i!=axis),keepdims=True);m[m==0]=1;s=m/127
    q=np.clip(np.round(w/s),-127,127).astype(np.int8);o=len(blob);blob.extend(q.tobytes());return o,q.size,s.ravel()
def putf(a):
    while len(blob)%4:blob.append(0)
    a=np.asarray(a,np.float32).ravel();o=len(blob);blob.extend(a.tobytes());return o,a.size
N=[n for n in g.node];i=2
def bn(n):
    ga,be,me,va=[W[x] for x in n.input[1:5]];k=ga/np.sqrt(va+at(n)['epsilon']);return k,be-me*k
while i<len(N):
    n=N[i]
    if n.op_type=='Conv':
        a=at(n);w=W[n.input[1]];k,b=bn(N[i+1]);w=w*k[:,None,None,None];p=W[N[i+2].input[1]].ravel();dw=a['group']>1
        assert len(n.input)==2 and N[i+2].op_type=='PRelu' and len(set(a['pads']))==1
        w=w.transpose(2,3,0,1) if dw else w.transpose(2,3,1,0)
        o,c,s=putq(w,2 if dw else 3);L.append(dict(t='d' if dw else 'c',s=a['strides'][0],p=a['pads'][0],shape=list(w.shape),w=o,q=putf(s)[0],b=putf(b)[0],a=putf(p)[0]));i+=3
    elif n.op_type=='BatchNormalization':
        k,b=bn(n);L.append(dict(t='n',q=putf(k)[0],b=putf(b)[0],shape=[len(k)]));i+=1
    elif n.op_type in('Dropout','Flatten'):i+=1
    elif n.op_type=='Gemm':
        w=W[n.input[1]];b=W[n.input[2]];k,b2=bn(N[i+1]);w=w*k[:,None];b=b*k+b2
        w=w.reshape(128,-1,7,7).transpose(2,3,1,0).reshape(-1,128)
        o,c,s=putq(w,1);L.append(dict(t='f',shape=list(w.shape),w=o,q=putf(s)[0],b=putf(b)[0]));i+=2
    else:raise Exception(n.op_type)
while len(blob)%4:blob.append(0)
import os;os.makedirs('public/face/v2',exist_ok=True);open('public/face/v2/sface.bin','wb').write(blob);json.dump(L,open('public/face/v2/sface.json','w'),separators=(',',':'));print(len(blob),len(L))
