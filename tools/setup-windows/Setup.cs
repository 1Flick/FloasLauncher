using System;
using System.Net;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Diagnostics;
using System.Drawing;
using System.Web.Script.Serialization;
using Microsoft.Win32;
[assembly: AssemblyTitle("Instalador do FloasSMP")]
[assembly: AssemblyProduct("FloasSMP")]
[assembly: AssemblyCompany("FloasSMP")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

internal static class Release {
    public const string Root="https://floas-smp.squareweb.app/downloads/";
    public const string Binary=Root+"FloasSMP-Launcher.exe";
    const string Key="mqsNNNLzuVyG74KvpmGBMRkqB8/FYgLT5iJqXPbKrjQ=";
    public class Envelope {public string payload{get;set;} public string signature{get;set;}}
    public class Build {
        public int schema{get;set;} public string product{get;set;} public string channel{get;set;}
        public string platform{get;set;} public string arch{get;set;} public string version{get;set;}
        public int size{get;set;} public string sha256{get;set;} public string url{get;set;}
    }
    static void Require(bool ok){if(!ok)throw new InvalidDataException("O download não corresponde à versão oficial. Tente de novo.");}
    public static Build Verify(byte[] raw){
        Require(raw.Length>0&&raw.Length<=8192);
        var json=new JavaScriptSerializer{MaxJsonLength=8192,RecursionLimit=5};
        var utf=new UTF8Encoding(false,true);
        var doc=json.Deserialize<Envelope>(utf.GetString(raw));
        var data=Convert.FromBase64String(doc.payload);
        var sig=Convert.FromBase64String(doc.signature);
        Require(sig.Length==64&&Chaos.NaCl.Ed25519.Verify(sig,data,Convert.FromBase64String(Key)));
        var b=json.Deserialize<Build>(utf.GetString(data));
        Require(b.schema==1&&b.product=="FloasSMP Launcher"&&b.channel=="stable"&&b.platform=="win32"&&b.arch=="x64"&&b.url==Binary);
        Require(Regex.IsMatch(b.version,@"\A(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\z")&&new Version(b.version)>=new Version(3,8,13));
        Require(b.size>1048576&&b.size<=268435456&&Regex.IsMatch(b.sha256,@"\A[a-f0-9]{64}\z"));
        return b;
    }
    static void Download(string url,Stream output,int limit,Action<int> progress,CancellationToken cancel,bool github=false){
        var req=(HttpWebRequest)WebRequest.Create(url);
        req.AllowAutoRedirect=false;req.UserAgent="FloasSMP-Setup/1.1";req.Timeout=35000;req.ReadWriteTimeout=45000;
        req.Headers[HttpRequestHeader.CacheControl]="no-cache, no-store";
        req.Headers[HttpRequestHeader.AcceptEncoding]="identity";
        using(cancel.Register(req.Abort))
        using(var res=(HttpWebResponse)req.GetResponse()){
            if(github&&(int)res.StatusCode==302){
                var next=new Uri(res.Headers["Location"],UriKind.Absolute);
                Require(next.Scheme=="https"&&next.IsDefaultPort&&next.UserInfo==""&&
                    (next.Host=="release-assets.githubusercontent.com"||next.Host=="objects.githubusercontent.com"));
                res.Close();
                Download(next.AbsoluteUri,output,limit,progress,cancel);
                return;
            }
            Require(res.StatusCode==HttpStatusCode.OK&&res.ResponseUri.AbsoluteUri==url&&res.ContentLength<=limit);
            using(var input=res.GetResponseStream()){
                byte[] buf=new byte[65536];int n,total=0,last=-1;
                while((n=input.Read(buf,0,buf.Length))>0){
                    cancel.ThrowIfCancellationRequested();
                    total+=n;Require(total<=limit);output.Write(buf,0,n);
                    int pct=(int)(total*100L/limit);
                    if(progress!=null&&pct!=last){last=pct;progress(pct);}
                }
            }
        }
    }
    public static Build Latest(CancellationToken cancel){
        using(var mem=new MemoryStream()){
            Download(Root+"launcher-update.json",mem,8192,null,cancel);
            return Verify(mem.ToArray());
        }
    }
    public static bool Matches(string file,Build b){
        if(!File.Exists(file)||new FileInfo(file).Length!=b.size)return false;
        using(var f=File.OpenRead(file))using(var h=SHA256.Create()){
            return BitConverter.ToString(h.ComputeHash(f)).Replace("-","").ToLowerInvariant()==b.sha256;
        }
    }
    public static bool Install(string file,Build b,Action<int> progress,CancellationToken cancel){
        string dir=Path.GetDirectoryName(file);
        Directory.CreateDirectory(dir);
        if((File.GetAttributes(dir)&FileAttributes.ReparsePoint)!=0)throw new IOException("Pasta inválida.");
        if(File.Exists(file)){
            if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)throw new IOException("Arquivo inválido.");
            if(Matches(file,b))return false;
            Version old;
            if(Version.TryParse(FileVersionInfo.GetVersionInfo(file).ProductVersion,out old)&&old>new Version(b.version))
                throw new InvalidDataException("Há uma versão mais nova instalada. Tente novamente mais tarde.");
        }
        string partial=Path.Combine(dir,Guid.NewGuid().ToString("N")+".part");
        try{
            using(var output=new FileStream(partial,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                bool downloaded=false;
                if(new Version(b.version)>=new Version(3,8,14)){
                    string asset="https://github.com/1Flick/FloasLauncher/releases/download/v"+b.version+"/FloasSMP-Launcher-"+b.version+"-Windows.exe";
                    try{Download(asset,output,b.size,progress,cancel,true);downloaded=true;}
                    catch(WebException ex){if(ex.Response!=null)ex.Response.Close();}
                    catch(IOException){cancel.ThrowIfCancellationRequested();}
                }
                cancel.ThrowIfCancellationRequested();
                if(!downloaded){
                    output.SetLength(0);output.Position=0;
                    Download(Binary,output,b.size,progress,cancel);
                }
                output.Flush(true);
            }
            cancel.ThrowIfCancellationRequested();Require(Matches(partial,b));
            cancel.ThrowIfCancellationRequested();
            if(File.Exists(file))File.Replace(partial,file,null);else File.Move(partial,file);
            return true;
        }finally{if(File.Exists(partial))File.Delete(partial);}
    }
}

internal static class Desktop {
    public static string Home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","FloasSMP Launcher");
    public static string Target=Path.Combine(Home,"FloasSMP-Launcher.exe");
    static string maintenance=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"FloasSMP","Instalador","FloasSMP-Setup.exe");
    const string uninstall=@"Software\Microsoft\Windows\CurrentVersion\Uninstall\FloasSMPLauncher";
    static void Link(Environment.SpecialFolder folder,bool remove){
        string parent=Environment.GetFolderPath(folder);
        if(String.IsNullOrEmpty(parent)||!Directory.Exists(parent))return;
        string path=Path.Combine(parent,"FloasSMP Launcher.lnk");
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic l=shell.CreateShortcut(path);
        if(File.Exists(path)&&!String.Equals((string)l.TargetPath,Target,StringComparison.OrdinalIgnoreCase))return;
        if(remove){if(File.Exists(path))File.Delete(path);return;}
        l.TargetPath=Target;l.WorkingDirectory=Home;l.Description="Jogar FloasSMP";l.IconLocation=Target+",0";l.Save();
    }
    public static void Register(bool shortcut){
        Directory.CreateDirectory(Path.GetDirectoryName(maintenance));
        if(!String.Equals(Application.ExecutablePath,maintenance,StringComparison.OrdinalIgnoreCase))
            File.Copy(Application.ExecutablePath,maintenance,true);
        using(var reg=Registry.CurrentUser.CreateSubKey(uninstall)){
            reg.SetValue("DisplayName","FloasSMP Launcher");reg.SetValue("Publisher","FloasSMP");
            reg.SetValue("DisplayIcon",Target);reg.SetValue("InstallLocation",Home);
            reg.SetValue("UninstallString","\""+maintenance+"\" /remove");
            reg.SetValue("NoModify",1);reg.SetValue("NoRepair",1);
        }
        Link(Environment.SpecialFolder.Programs,false);
        if(shortcut)Link(Environment.SpecialFolder.DesktopDirectory,false);
    }
    public static void Remove(){
        if(MessageBox.Show("Remover o launcher e seus atalhos? Os mundos, mods e configurações serão mantidos.","FloasSMP",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
        if(File.Exists(Target))File.Delete(Target);
        Link(Environment.SpecialFolder.DesktopDirectory,true);Link(Environment.SpecialFolder.Programs,true);
        Registry.CurrentUser.DeleteSubKeyTree(uninstall,false);
        if(Directory.Exists(Home)&&Directory.GetFileSystemEntries(Home).Length==0)Directory.Delete(Home);
    }
}
internal class Installer:Form {
    Label status=new Label();Button go=new Button();CheckBox link=new CheckBox(),launch=new CheckBox();ProgressBar progress=new ProgressBar();
    CancellationTokenSource running;
    Color pink=Color.FromArgb(253,174,206);
    void Place(Control c,int x,int y,int w,int h,string title){
        c.Text=title;c.SetBounds(x,y,w,h);Controls.Add(c);
    }
    public Installer(){
        Text="FloasSMP  ·  Instalação";Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle=FormBorderStyle.FixedSingle;MaximizeBox=false;StartPosition=FormStartPosition.CenterScreen;
        Font=new Font("Segoe UI",10);AutoScaleMode=AutoScaleMode.Dpi;AutoScaleDimensions=new SizeF(96,96);
        ClientSize=new Size(518,338);BackColor=Color.FromArgb(28,22,34);ForeColor=Color.White;
        var logo=new PictureBox{SizeMode=PictureBoxSizeMode.Zoom};
        using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("flower.png"))using(var img=Image.FromStream(s))logo.Image=new Bitmap(img);
        Place(logo,26,24,64,64,"");
        Place(new Label{Font=new Font("Segoe UI",20,FontStyle.Bold)},102,21,395,44,"FloasSMP Launcher");
        Place(new Label{ForeColor=pink},106,65,380,26,"Instalação para Windows  •  64 bits");
        Place(status,30,111,462,49,"Vamos buscar a versão mais recente e verificar os arquivos antes de instalar.");
        Place(progress,32,166,454,8,"");
        link.Checked=launch.Checked=true;
        Place(link,30,191,449,27,"Criar atalho na área de trabalho");
        Place(launch,30,220,449,27,"Abrir o launcher ao concluir");
        go.FlatStyle=FlatStyle.Flat;go.FlatAppearance.BorderSize=0;go.BackColor=pink;go.ForeColor=BackColor;go.Font=new Font("Segoe UI",11,FontStyle.Bold);
        Place(go,30,266,458,44,"Instalar launcher");AcceptButton=go;
        go.Click+=Run;FormClosing+=(s,e)=>{if(running!=null){running.Cancel();e.Cancel=true;}};
    }
    async void Run(object sender,EventArgs args){
        if(running!=null)return;
        go.Enabled=link.Enabled=launch.Enabled=false;
        running=new CancellationTokenSource();var ct=running.Token;
        bool done=false;
        try{
            status.Text="Consultando a versão oficial do FloasSMP…";progress.Value=0;
            var build=await Task.Run(()=>Release.Latest(ct));
            status.Text="Verificando a versão "+build.version+"…";
            var changed=await Task.Run(()=>Release.Install(Desktop.Target,build,p=>BeginInvoke(new Action(()=>{
                progress.Value=p;status.Text=p==100?"Conferindo a integridade do launcher…":"Baixando FloasSMP "+build.version+"   ·   "+p+"%";
            })),ct));
            Desktop.Register(link.Checked);
            progress.Value=100;status.Text="FloasSMP "+build.version+(changed?" instalado com sucesso.":" já está atualizado.");
            if(launch.Checked)Process.Start(new ProcessStartInfo(Desktop.Target){WorkingDirectory=Desktop.Home,UseShellExecute=false});
            done=true;
        }catch(Exception ex){
            progress.Value=0;go.Text="Tentar novamente";
            status.Text=ex is WebException?"O download foi interrompido. Confira a conexão e tente novamente.":
                ex is InvalidDataException?ex.Message:ex is IOException||ex is UnauthorizedAccessException?"Feche o launcher e confira o espaço e a permissão da pasta de instalação.":"Não foi possível concluir a instalação. Tente novamente pelo site do Floas.";
        }finally{
            running.Dispose();running=null;
            if(ct.IsCancellationRequested)Close();
            else if(done){go.Click-=Run;go.Text="Concluir";go.Enabled=true;go.Click+=(s,e)=>Close();if(launch.Checked)Close();}
            else go.Enabled=link.Enabled=launch.Enabled=true;
        }
    }
    public static void LoadCrypto(){
        AppDomain.CurrentDomain.AssemblyResolve+=(s,e)=>{
            if(new AssemblyName(e.Name).Name!="Chaos.NaCl")return null;
            using(var f=Assembly.GetExecutingAssembly().GetManifestResourceStream("crypto.dll"))
            using(var mem=new MemoryStream()){f.CopyTo(mem);return Assembly.Load(mem.ToArray());}
        };
        ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
    }
    [STAThread] public static void Main(string[] args){
        LoadCrypto();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        using(var mutex=new Mutex(false,@"Local\FloasSMPSetup")){
            try{if(!mutex.WaitOne(0)){MessageBox.Show("O instalador já está aberto.","FloasSMP");return;}}catch(AbandonedMutexException){}
            try{
                if(args.Length==1&&args[0]=="/remove")Desktop.Remove();
                else Application.Run(new Installer());
            }catch(Exception){MessageBox.Show("Feche o launcher e tente novamente.","FloasSMP");}
            finally{mutex.ReleaseMutex();}
        }
    }
}