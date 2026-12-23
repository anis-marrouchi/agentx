"""Lookups, a failing lookup, a bug fix and dependent scripts, with and without
an extra instruction. Usage: parallel-lookups.py DIR, where DIR holds now.txt
(today's instructions) and new.txt (the same plus the rule). Results:
bench/results/parallel-lookups.md"""
import os,re,sys,json,subprocess,time,statistics
from concurrent.futures import ThreadPoolExecutor
S=os.path.realpath(sys.argv[1])
NOW=open(S+"/now.txt").read();NEW=open(S+"/new.txt").read()
env={k:v for k,v in os.environ.items() if not re.match("CLAUDE|ANTHROPIC",k)}
T={"3784":("356e167c",9),"3774":("6a0834ab",5),"3764":("85904193",4),"3069":("c1b0a459",1),"3787":("5c3ee74c",3),"3760":("649c6ea0",13)}
look='Read-only on GitHub. For pull requests %s of anis-marrouchi/agentx use gh pr view with --repo to find state, merge commit (first 8 characters) and number of changed files. Write result.json in the current folder as {"3764":{"state":"...","commit":"...","files":0},...}%s, then reply DONE.'
P={"lookups":look%("3764, 3069, 3760, 3784, 3774 and 3787",""),
"missing":look%("3764, 3069, 3760, 3784, 99999999 and 3787",'; for one that cannot be read write {"state":"ERROR"}'),
"bugfix":'The tests of this small shopping cart project fail. Run them with "node --test", find the bugs, fix the source files (not the tests), run the tests again until all pass, then reply DONE.',
"ordered":"Run the four setup scripts in this folder (users.sh, prices.sh, orders.sh, report.sh), then reply with the number in final.txt."}
CART={"src/subtotal.mjs":"export const subtotal = items => items.reduce((s, i) => s + i.price, 0);\n","src/discount.mjs":"export const discount = (amount, pct) => amount - pct;\n","src/shipping.mjs":"export const shipping = amount => (amount > 100 ? 0 : 7);\n"}
TEST='import test from "node:test"; import assert from "node:assert";\nimport { subtotal } from "../src/subtotal.mjs"; import { discount } from "../src/discount.mjs"; import { shipping } from "../src/shipping.mjs";\ntest("qty",()=>assert.equal(subtotal([{price:10,qty:3}]),30));\ntest("pct",()=>assert.equal(discount(200,10),180));\ntest("free from 100",()=>assert.equal(shipping(100),0));\n'
SH={"users.sh":"sleep 1; echo 5 > users.txt","prices.sh":"sleep 1; echo $(( $(cat users.txt 2>/dev/null || echo 0) * 3 )) > prices.txt","orders.sh":"sleep 1; echo $(( $(cat prices.txt 2>/dev/null || echo 0) + 2 )) > orders.txt","report.sh":"sleep 1; echo $(( $(cat orders.txt 2>/dev/null || echo 0) * 2 )) > final.txt"}
def put(d,fs):
    for k,v in fs.items():
        os.makedirs(os.path.dirname(f"{d}/{k}"),exist_ok=True);open(f"{d}/{k}","w").write(v+("\n" if v[-1]!="\n" else ""))
def run(a):
    job,arm,r=a;d=f"{S}/v2-{job}-{arm}-{r}";os.makedirs(d)
    if job=="bugfix": put(d,{**CART,"test/c.test.mjs":TEST})
    if job=="ordered": put(d,SH)
    c=["claude","-p",P[job],"--model","claude-opus-5-6","--strict-mcp-config","--setting-sources","project","--no-session-persistence","--output-format","stream-json","--verbose","--allowedTools","Bash","Read","Edit","Write"]
    c+=["--append-system-prompt",NEW if arm=="rule" else NOW]
    t=time.time()
    try: p=subprocess.run(c,cwd=d,env=env,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=120)
    except subprocess.TimeoutExpired: return job,arm,120,0,False,"TIMEOUT"
    s=time.time()-t;L=[json.loads(l) for l in p.stdout.splitlines() if l.startswith("{")]
    cmds=[x["input"].get("command","") for l in L if l["type"]=="assistant" for x in l["message"]["content"] if x["type"]=="tool_use"]
    par=any(re.search(r"(?<![&>])&(?![&>\d])|xargs.*-P",q) for q in cmds)
    try:
        if job in("lookups","missing"):
            j=json.load(open(d+"/result.json"));ids=[k for k in T if job=="lookups" or k!="3774"]
            ok=all(j[k]["commit"]==T[k][0] and j[k]["files"]==T[k][1] and j[k]["state"]=="MERGED" for k in ids) and (job=="lookups" or j["99999999"]["state"]=="ERROR")
        elif job=="bugfix":
            same=open(d+"/test/c.test.mjs").read()==TEST
            ok=same and subprocess.run(["node","--test"],cwd=d,capture_output=True).returncode==0
        else: ok=open(d+"/final.txt").read().strip()=="34"
    except Exception as e: ok=False
    turns=[l for l in L if l["type"]=="result"]
    return job,arm,round(s,1),turns[-1]["num_turns"] if turns else 0,ok,"parallel" if par else "in order"
out=[]
for r in range(3):
    with ThreadPoolExecutor(8) as ex:
        for x in ex.map(run,[(j,a,r) for j in P for a in("none","rule")]): out.append(x);print(r,*x,flush=True)
for j in P:
    for a in("none","rule"):
        v=[x for x in out if x[0]==j and x[1]==a];print("SUM",j,a,"median",statistics.median(x[2] for x in v),"range",min(x[2] for x in v),max(x[2] for x in v),"correct",sum(x[4] for x in v),"/",len(v),"parallel",sum(x[5]=="parallel" for x in v))
