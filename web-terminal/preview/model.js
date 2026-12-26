import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';

window.addEventListener('message',async e=>{
  if(e.source!==parent||!e.ports[0])return;
  const port=e.ports[0];
  try{
    const {bytes,dark}=e.data;
    const manager=new T.LoadingManager();
    manager.setURLModifier(url=>{
      if(!/^(data:|blob:)/.test(url))throw Error('请导出内含资源的 GLB');
      return url;
    });
    const {scene}=await new GLTFLoader(manager).parseAsync(bytes,'');
    const box=new T.Box3().setFromObject(scene);
    const radius=box.getBoundingSphere(new T.Sphere()).radius;
    if(!(radius>0&&Number.isFinite(radius)))throw Error('模型没有可见几何体');
    const renderer=new T.WebGLRenderer({antialias:true});
    renderer.setPixelRatio(Math.min(2,devicePixelRatio));
    renderer.setClearColor(dark?0x1b1f25:0xf4f5f7);
    document.body.append(renderer.domElement);
    const camera=new T.PerspectiveCamera(38,1,radius/500,radius*150);
    const controls=new OrbitControls(camera,renderer.domElement);
    controls.maxDistance=radius*90;
    const light=new T.DirectionalLight(0xffffff,2.1);
    light.position.set(3,6,5);
    scene.add(new T.HemisphereLight(0xffffff,0x989faf,2),light);
    const render=()=>renderer.render(scene,camera);
    function fit(direction){
      const d=1.15*radius/Math.sin(camera.getEffectiveFOV()*Math.PI/360)/Math.min(1,camera.aspect);
      box.getCenter(controls.target);
      camera.position.copy(controls.target).addScaledVector(new T.Vector3(...direction).normalize(),d);
      controls.update();render();
    }
    function resize(){
      if(!innerWidth||!innerHeight)return;
      camera.aspect=innerWidth/innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(innerWidth,innerHeight);
      render();
    }
    const views={'等轴':[1,0.8,1],'正视':[0,0,1],'侧视':[1,0,0],'俯视':[0,1,0]};
    for(const [title,dir] of Object.entries(views)){
      const button=document.createElement('button');
      button.textContent=title;button.onclick=()=>fit(dir);
      document.querySelector('nav').append(button);
    }
    controls.addEventListener('change',render);
    window.addEventListener('resize',resize);
    resize();fit(views['等轴']);
    port.postMessage({ready:true});
  }catch(err){port.postMessage({error:'模型无法显示，请检查 GLB 和 WebGL 支持。'+err.message})}
},{once:true});
