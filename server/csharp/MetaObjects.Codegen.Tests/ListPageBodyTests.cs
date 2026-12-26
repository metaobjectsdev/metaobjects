using System.Text.Json;
using System.Text.Json.Serialization;
using MetaObjects.AspNetCore;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class ListPageBodyTests
{
    [Theory]
    [InlineData(JsonIgnoreCondition.WhenWritingNull)]
    [InlineData(JsonIgnoreCondition.WhenWritingDefault)]
    public void LastPage_KeepsEveryRequestedMember_WhenTheHostIgnoresNullOrDefault(JsonIgnoreCondition condition)
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = condition };

        var body = ListMarker.PageBody(Array.Empty<int>(), total: 0, more: false, includeNext: true, next: null);

        Assert.Equal("""{"rows":[],"total":0,"more":false,"next":null}""", JsonSerializer.Serialize(body, options));
    }

    [Fact]
    public void Page_OmitsTheMembersTheRequestDidNotAskFor()
    {
        var body = ListMarker.PageBody(Array.Empty<int>(), total: null, more: null, includeNext: false, next: null);

        Assert.Equal("""{"rows":[]}""", JsonSerializer.Serialize(body, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
    }
}
